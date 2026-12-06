// WebAssembly entry points for the Dust3D core.
//
// Threading model
// ---------------
// The module's main runtime thread is a dedicated Web Worker (never the page). Mesh
// generation does NOT run on it: d3_generate() starts a pthread and returns at once.
// That matters because the core spawns std::threads (one per wrap island, and a
// parallel_for over every core inside each), and when Emscripten's pre-made worker
// pool runs dry it can only make a new Worker from the runtime thread's event loop.
// If generation blocked that thread, a busy model would deadlock.
//
// When a generation finishes, its pthread hands the result back to the runtime thread
// (MAIN_THREAD_ASYNC_EM_ASM), which calls Module.onGenerated(requestId, resultPtr).
// JavaScript copies the buffers out of the shared heap and calls d3_result_free().
//
// One generation runs at a time (the cache is not thread safe); the worker script
// coalesces requests so only the newest pending snapshot is generated next.

#include <emscripten/emscripten.h>
#include <emscripten/threading.h>

#include <dust3d/base/object.h>
#include <dust3d/base/snapshot.h>
#include <dust3d/base/snapshot_xml.h>
#include <dust3d/mesh/mesh_generator.h>

#include "texture.h"

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace {

// Held by the generation thread for a whole generation. Never take it on the runtime
// thread: a generation can need that thread to spawn a worker for the core's
// std::threads, and waiting on each other would deadlock. Settings from JS go
// through atomics instead.
std::mutex g_generateMutex;
std::unique_ptr<dust3d::MeshGenerator::GeneratedCacheContext> g_cache; // guarded by g_generateMutex
std::atomic<float> g_smoothShadingAngle { 60.0f };
std::atomic<bool> g_resetCacheRequested { false };
std::atomic<bool> g_forgetModelsRequested { false };

// The latest generation's object and snapshot, for texturing (Document::meshReady keeps
// the same pair). Replaced by each generation; texture jobs copy the pointer.
struct TextureInput {
    int requestId = 0;
    std::shared_ptr<const dust3d::Object> object;
    std::shared_ptr<const dust3d::Snapshot> snapshot;
};
std::mutex g_textureInputMutex; // short holds only: safe on the runtime thread
TextureInput g_textureInput;
// One texture job at a time (they are heavy); held only by texture threads.
std::mutex g_textureMutex;

// Flat, render-ready buffers. Layout is read from JS through the accessors below.
struct Result {
    int ok = 0;
    double milliseconds = 0;
    // Unindexed triangles (3 corners each): smooth normals differ per corner.
    std::vector<float> positions; // xyz per corner
    std::vector<float> normals; // xyz per corner
    std::vector<float> colors; // rgba per corner
    // Edges of the triangle-and-quad faces (the Dust3D wireframe), as line segments.
    std::vector<float> edges; // xyz xyz per segment
    std::string log;
    // Texture results only:
    std::vector<float> uvs; // uv per corner
    engine::TextureImage color, normal, orm, emissive;
    int materialFlags = 0; // 1 metalness, 2 roughness, 4 occlusion (in orm), 8 alpha
};

void buildResult(dust3d::Object& object, Result& result)
{
    const auto* vertexNormals = object.triangleVertexNormals();
    const auto* vertexUvs = object.triangleVertexUvs();
    const size_t triangleCount = object.triangles.size();
    if (vertexUvs)
        result.uvs.reserve(triangleCount * 6);
    result.positions.reserve(triangleCount * 9);
    result.normals.reserve(triangleCount * 9);
    result.colors.reserve(triangleCount * 12);
    for (size_t i = 0; i < triangleCount; ++i) {
        const auto& triangle = object.triangles[i];
        dust3d::Vector3 faceNormal;
        if (!vertexNormals && i < object.triangleNormals.size())
            faceNormal = object.triangleNormals[i];
        for (size_t j = 0; j < 3; ++j) {
            const size_t v = triangle[j];
            const auto& p = object.vertices[v];
            result.positions.insert(result.positions.end(), { (float)p.x(), (float)p.y(), (float)p.z() });
            if (vertexUvs) {
                const bool has = i < vertexUvs->size() && j < (*vertexUvs)[i].size();
                result.uvs.push_back(has ? (float)(*vertexUvs)[i][j].x() : 0.0f);
                result.uvs.push_back(has ? (float)(*vertexUvs)[i][j].y() : 0.0f);
            }
            const auto& n = vertexNormals ? (*vertexNormals)[i][j] : faceNormal;
            result.normals.insert(result.normals.end(), { (float)n.x(), (float)n.y(), (float)n.z() });
            if (v < object.vertexColors.size()) {
                const auto& c = object.vertexColors[v];
                result.colors.insert(result.colors.end(), { (float)c.r(), (float)c.g(), (float)c.b(), (float)c.alpha() });
            } else {
                result.colors.insert(result.colors.end(), { 1.0f, 1.0f, 1.0f, 1.0f });
            }
        }
    }

    // Unique undirected edges of the faces as the user modelled them (quads stay quads).
    std::set<std::pair<size_t, size_t>> seen;
    for (const auto& face : object.triangleAndQuads) {
        for (size_t j = 0; j < face.size(); ++j) {
            size_t a = face[j], b = face[(j + 1) % face.size()];
            if (a > b)
                std::swap(a, b);
            if (!seen.insert({ a, b }).second)
                continue;
            const auto& pa = object.vertices[a];
            const auto& pb = object.vertices[b];
            result.edges.insert(result.edges.end(),
                { (float)pa.x(), (float)pa.y(), (float)pa.z(), (float)pb.x(), (float)pb.y(), (float)pb.z() });
        }
    }
}

void generate(int requestId, std::string xml, bool rootDirty)
{
    auto* result = new Result;
    {
        std::lock_guard<std::mutex> lock(g_generateMutex);
        const auto start = std::chrono::steady_clock::now();
        if (g_resetCacheRequested.exchange(false))
            g_cache.reset();
        if (g_forgetModelsRequested.exchange(false))
            engine::forgetParsedModels();
        try {
            auto* snapshot = new dust3d::Snapshot;
            dust3d::loadSnapshotFromXmlString(snapshot, xml.data()); // rapidxml parses in place
            // The root component has no element in the XML to carry __dirty.
            snapshot->rootComponent["__dirty"] = rootDirty ? "true" : "false";
            auto imported = engine::importedModels(*snapshot); // may set components' colorImageId
            dust3d::MeshGenerator generator(snapshot); // takes ownership of snapshot
            if (!imported.empty())
                generator.setImportedModelData(std::move(imported));
            generator.setDefaultPartColor(dust3d::Color::createWhite());
            generator.setSmoothShadingThresholdAngleDegrees(g_smoothShadingAngle.load());
            if (!g_cache)
                g_cache = std::make_unique<dust3d::MeshGenerator::GeneratedCacheContext>();
            generator.setGeneratedCacheContext(g_cache.get());
            generator.setId((uint64_t)requestId);
            generator.generate();
            std::unique_ptr<dust3d::Object> object(generator.takeObject());
            if (object) {
                buildResult(*object, *result);
                result->ok = generator.isSuccessful() ? 1 : 2; // 2: partial (some parts failed)
                std::shared_ptr<const dust3d::Snapshot> generatedSnapshot(generator.takeSnapshot());
                std::lock_guard<std::mutex> inputLock(g_textureInputMutex);
                g_textureInput = { requestId, std::shared_ptr<const dust3d::Object>(std::move(object)), generatedSnapshot };
            }
        } catch (const std::exception& e) {
            result->log = e.what();
            // A half-updated cache is not trustworthy; start clean next time.
            g_cache.reset();
        } catch (...) {
            result->log = "unknown exception";
            g_cache.reset();
        }
        result->milliseconds = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
    }
    MAIN_THREAD_ASYNC_EM_ASM({ Module.onGenerated($0, $1); }, requestId, result);
}

void texture(int requestId, int maxAtlasSize)
{
    TextureInput input;
    {
        std::lock_guard<std::mutex> lock(g_textureInputMutex);
        input = g_textureInput;
    }
    auto* result = new Result;
    if (input.requestId != requestId || !input.object) {
        result->ok = 3; // stale: a newer mesh replaced the one asked for
        MAIN_THREAD_ASYNC_EM_ASM({ Module.onTextured($0, $1); }, requestId, result);
        return;
    }
    {
        std::lock_guard<std::mutex> lock(g_textureMutex);
        const auto start = std::chrono::steady_clock::now();
        // Skip work a newer mesh has made pointless while this job waited its turn.
        bool stale;
        {
            std::lock_guard<std::mutex> inputLock(g_textureInputMutex);
            stale = g_textureInput.requestId != requestId;
        }
        if (stale) {
            result->ok = 3;
        } else {
            try {
                auto output = engine::generateTexture(*input.object, *input.snapshot, maxAtlasSize);
                if (output && output->object) {
                    buildResult(*output->object, *result);
                    result->color = std::move(output->color);
                    result->normal = std::move(output->normal);
                    result->orm = std::move(output->orm);
                    result->emissive = std::move(output->emissive);
                    result->materialFlags = (output->hasMetalness ? 1 : 0) | (output->hasRoughness ? 2 : 0)
                        | (output->hasOcclusion ? 4 : 0) | (output->alphaEnabled ? 8 : 0);
                    result->ok = 1;
                }
            } catch (const std::exception& e) {
                result->log = e.what();
            } catch (...) {
                result->log = "unknown exception";
            }
        }
        result->milliseconds = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
    }
    MAIN_THREAD_ASYNC_EM_ASM({ Module.onTextured($0, $1); }, requestId, result);
}

} // namespace

extern "C" {

// UV-unwraps and textures the mesh of generation `requestId` on its own thread, if
// that is still the latest generation; Module.onTextured(requestId, resultPtr) follows
// (status 3: stale, skipped). maxAtlasSize > 0 caps the atlas side.
EMSCRIPTEN_KEEPALIVE void d3_texture(int requestId, int maxAtlasSize)
{
    std::thread(texture, requestId, maxAtlasSize).detach();
}

// A document image (component colorImageId), RGBA rows top first. Copied.
EMSCRIPTEN_KEEPALIVE void d3_add_image(const char* id, const uint8_t* rgba, int width, int height)
{
    engine::addImage(id, rgba, width, height);
}

// An imported model's .glb, by importedModelId. Copied.
EMSCRIPTEN_KEEPALIVE void d3_add_model(const char* id, const uint8_t* glb, int size)
{
    engine::addModel(id, glb, (size_t)size);
}

// The pixels of an image encoded inside a .glb (JS decodes it): what the model reader
// gets for those bytes. RGBA rows top first. Copied.
EMSCRIPTEN_KEEPALIVE void d3_add_decoded_image(const uint8_t* encoded, int encodedSize, const uint8_t* rgba, int width, int height)
{
    engine::addDecodedImage(encoded, (size_t)encodedSize, rgba, width, height);
}

// Drops a document's images and models (before loading another's).
EMSCRIPTEN_KEEPALIVE void d3_clear_assets()
{
    engine::clearModels();
    engine::clearImages();
    g_forgetModelsRequested = true; // parsed models belong to the generation thread
}

EMSCRIPTEN_KEEPALIVE uint32_t d3_result_uv_float_count(Result* r) { return (uint32_t)r->uvs.size(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_uvs(Result* r) { return r->uvs.data(); }
EMSCRIPTEN_KEEPALIVE int d3_result_material_flags(Result* r) { return r->materialFlags; }
// Texture images: which 0 color, 1 normal, 2 orm, 3 emissive. Width 0 when absent.
static engine::TextureImage* image(Result* r, int which)
{
    switch (which) {
    case 0: return &r->color;
    case 1: return &r->normal;
    case 2: return &r->orm;
    default: return &r->emissive;
    }
}
EMSCRIPTEN_KEEPALIVE int d3_result_image_width(Result* r, int which) { return image(r, which)->width; }
EMSCRIPTEN_KEEPALIVE int d3_result_image_height(Result* r, int which) { return image(r, which)->height; }
EMSCRIPTEN_KEEPALIVE uint8_t* d3_result_image_rgba(Result* r, int which) { return image(r, which)->rgba.data(); }

// Starts generating the snapshot (Dust3D model XML, UTF-8) on its own thread and
// returns immediately. Module.onGenerated(requestId, resultPtr) is called later on
// the runtime thread. Parts and components with __dirty="true" are rebuilt, and the
// root (the whole model) when rootDirty; the rest come from the cache of earlier
// generations.
EMSCRIPTEN_KEEPALIVE void d3_generate(int requestId, const char* xml, int rootDirty)
{
    std::thread(generate, requestId, std::string(xml), rootDirty != 0).detach();
}

// Drops every cached part and component before the next generation (on opening
// another document). Never blocks.
EMSCRIPTEN_KEEPALIVE void d3_reset_cache()
{
    g_resetCacheRequested = true;
}

// Takes effect from the next generation. Never blocks.
EMSCRIPTEN_KEEPALIVE void d3_set_smooth_shading_angle(float degrees)
{
    g_smoothShadingAngle = degrees;
}

EMSCRIPTEN_KEEPALIVE int d3_result_ok(Result* r) { return r->ok; }
EMSCRIPTEN_KEEPALIVE double d3_result_ms(Result* r) { return r->milliseconds; }
EMSCRIPTEN_KEEPALIVE uint32_t d3_result_corner_count(Result* r) { return (uint32_t)(r->positions.size() / 3); }
EMSCRIPTEN_KEEPALIVE float* d3_result_positions(Result* r) { return r->positions.data(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_normals(Result* r) { return r->normals.data(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_colors(Result* r) { return r->colors.data(); }
EMSCRIPTEN_KEEPALIVE uint32_t d3_result_edge_float_count(Result* r) { return (uint32_t)r->edges.size(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_edges(Result* r) { return r->edges.data(); }
EMSCRIPTEN_KEEPALIVE const char* d3_result_log(Result* r) { return r->log.c_str(); }
EMSCRIPTEN_KEEPALIVE void d3_result_free(Result* r) { delete r; }

} // extern "C"

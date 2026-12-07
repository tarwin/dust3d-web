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

#include "rig.h"
#include "texture.h"

#include <atomic>
#include <chrono>
#include <iostream>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace {

// The core's seam report (MeshGenerator::reportSeams): with DUST3D_SEAM_REPORT set it
// prints one "SEAM_REPORT ..." line to std::cout per union, saying how well the join
// was bridged. Probe generations (d3_probe) hand those lines to JavaScript, which scores
// the joins (src/agent/seams.ts). Lines come from whichever thread did the union, so
// each thread gathers its own line and only finished SEAM_REPORT lines are kept.
class SeamCapture : public std::streambuf {
public:
    std::string take()
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        std::string out;
        out.swap(m_lines);
        return out;
    }
    void clear()
    {
        std::lock_guard<std::mutex> lock(m_mutex);
        m_lines.clear();
    }

protected:
    int overflow(int c) override
    {
        if (c != traits_type::eof())
            put((char)c);
        return traits_type::not_eof(c);
    }
    std::streamsize xsputn(const char* s, std::streamsize n) override
    {
        for (std::streamsize i = 0; i < n; ++i)
            put(s[i]);
        return n;
    }
    int sync() override { return 0; }

private:
    static constexpr const char* kPrefix = "SEAM_REPORT";
    void put(char c)
    {
        // per thread: the line so far, and whether it can still be a seam line
        thread_local std::string line;
        thread_local bool keep = true;
        if (c == '\n') {
            if (keep && line.size() >= std::strlen(kPrefix)) {
                std::lock_guard<std::mutex> lock(m_mutex);
                m_lines += line;
                m_lines += '\n';
            }
            line.clear();
            keep = true;
            return;
        }
        if (!keep)
            return;
        const size_t at = line.size();
        if (at < std::strlen(kPrefix) && kPrefix[at] != c) {
            keep = false; // not a seam line: drop it without buffering
            line.clear();
            return;
        }
        line += c;
    }
    std::mutex m_mutex;
    std::string m_lines;
};
SeamCapture g_seamCapture;

} // namespace

// The core reads DUST3D_SEAM_REPORT once, on its first generation.
static const bool g_seamReportOn = [] {
    setenv("DUST3D_SEAM_REPORT", "1", 1);
    return true;
}();

#ifndef DUST3D_LOG
// The bundled third-party code (the autoremesher behind wraps) writes progress straight
// to std::cerr and std::cout, bypassing dust3dDebug (see quiet_debug.h). Every line
// would be proxied from its pthread to the runtime thread: a cloth wrap writes hundreds
// of thousands. std::cerr fails (its writes are no-ops); std::cout goes to the seam
// capture, which keeps the seam report and drops the rest.
static const bool g_quietStreams = [] {
    std::cout.rdbuf(&g_seamCapture);
    std::cerr.setstate(std::ios::badbit);
    return true;
}();
#endif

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

// The latest rig (from the latest texture job of a rigged model), for animation jobs.
struct RigState {
    int requestId = 0;
    std::shared_ptr<const engine::RigOutput> rig;
};
std::mutex g_rigMutex; // short holds only
RigState g_rig;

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
    // Probe results only: the core's SEAM_REPORT lines (see SeamCapture).
    std::string seams;
    // Texture results only:
    std::vector<float> uvs; // uv per corner
    engine::TextureImage color, normal, orm, emissive;
    int materialFlags = 0; // 1 metalness, 2 roughness, 4 occlusion (in orm), 8 alpha
    // Rigged models only (texture results):
    std::vector<float> skinJoints; // 4 bone indices per corner
    std::vector<float> skinWeights; // 4 weights per corner
    // Bones: JSON [{"name","parent"}...]; per bone 16 rest-world then 16 inverse-bind
    // floats (column-major, as Three.js). Animations: JSON header, then per frame the
    // time and 16 world-matrix floats per bone, in the header's bone order.
    std::string json;
    std::vector<float> matrices;
    float groundOffset = 0;
    std::string rigError;
    // Generation results: the core's preview mesh of each component it regenerated (the
    // desktop's part thumbnails). JSON [{"id","vertices","indices"}...]; per preview, xyz
    // then rgb per vertex in previewFloats, triangle indices in previewIndices.
    std::string previewJson;
    std::vector<float> previewFloats;
    std::vector<uint32_t> previewIndices;
};

std::string jsonString(const std::string& s);

void buildPreviews(dust3d::MeshGenerator& generator, Result& result)
{
    const auto& previews = generator.generatedComponentPreviews();
    result.previewJson = "[";
    bool first = true;
    for (const auto& id : generator.generatedPreviewComponentIds()) {
        auto it = previews.find(id);
        if (it == previews.end() || !it->second.cutFaceTemplate.empty())
            continue; // cut faces are drawn from their points, as in the options
        const auto& preview = it->second;
        const size_t indexStart = result.previewIndices.size();
        for (const auto& face : preview.triangles) {
            for (size_t j = 2; j < face.size(); ++j) // fan, should a face not be a triangle
                result.previewIndices.insert(result.previewIndices.end(), { (uint32_t)face[0], (uint32_t)face[j - 1], (uint32_t)face[j] });
        }
        for (const auto& v : preview.vertices)
            result.previewFloats.insert(result.previewFloats.end(), { (float)v.x(), (float)v.y(), (float)v.z() });
        for (size_t i = 0; i < preview.vertices.size(); ++i) {
            const auto& c = i < preview.vertexProperties.size() ? std::get<0>(preview.vertexProperties[i]) : preview.color;
            result.previewFloats.insert(result.previewFloats.end(), { (float)c.r(), (float)c.g(), (float)c.b() });
        }
        result.previewJson += (first ? "" : ",") + std::string("{\"id\":") + jsonString(id.toString())
            + ",\"vertices\":" + std::to_string(preview.vertices.size())
            + ",\"indices\":" + std::to_string(result.previewIndices.size() - indexStart) + "}";
        first = false;
    }
    result.previewJson += "]";
}

std::string jsonString(const std::string& s)
{
    std::string out = "\"";
    for (char c : s) {
        if (c == '"' || c == '\\')
            out += '\\';
        if ((unsigned char)c < 0x20)
            continue;
        out += c;
    }
    return out + "\"";
}

void appendMatrix(std::vector<float>& out, const dust3d::Matrix4x4& m)
{
    const double* d = m.constData();
    for (int i = 0; i < 16; ++i)
        out.push_back((float)d[i]);
}

void buildRigResult(const dust3d::Object& object, const engine::RigOutput& rig, Result& result)
{
    std::map<std::string, int> index;
    result.json = "[";
    for (size_t i = 0; i < rig.rig.bones.size(); ++i) {
        const auto& bone = rig.rig.bones[i];
        index[bone.name] = (int)i;
        result.json += (i ? "," : "") + std::string("{\"name\":") + jsonString(bone.name) + ",\"parent\":" + jsonString(bone.parent) + "}";
        auto world = rig.restWorld.find(bone.name);
        auto inverse = rig.inverseBind.find(bone.name);
        appendMatrix(result.matrices, world == rig.restWorld.end() ? dust3d::Matrix4x4() : world->second);
        appendMatrix(result.matrices, inverse == rig.inverseBind.end() ? dust3d::Matrix4x4() : inverse->second);
    }
    result.json += "]";
    result.groundOffset = rig.groundOffset;

    // Per corner, as buildResult lays the corners out.
    const std::vector<std::pair<std::string, float>>* influences[4] = { &object.vertexBone1, &object.vertexBone2, &object.vertexBone3, &object.vertexBone4 };
    result.skinJoints.reserve(object.triangles.size() * 12);
    result.skinWeights.reserve(object.triangles.size() * 12);
    for (const auto& triangle : object.triangles) {
        for (size_t j = 0; j < 3; ++j) {
            const size_t v = triangle[j];
            float joints[4] = { 0, 0, 0, 0 }, weights[4] = { 0, 0, 0, 0 }, total = 0;
            for (int k = 0; k < 4; ++k) {
                if (v >= influences[k]->size())
                    continue;
                const auto& influence = (*influences[k])[v];
                auto it = index.find(influence.first);
                if (influence.first.empty() || it == index.end() || influence.second <= 0)
                    continue;
                joints[k] = (float)it->second;
                weights[k] = influence.second;
                total += influence.second;
            }
            if (total <= 0) { // unbound: follow the root
                weights[0] = 1;
                total = 1;
            }
            for (int k = 0; k < 4; ++k) {
                result.skinJoints.push_back(joints[k]);
                result.skinWeights.push_back(weights[k] / total);
            }
        }
    }
}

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

// probe: a full rebuild in a cache of its own, for checking a document (seams, metrics)
// without touching the live document's cache, texture input or thumbnails.
void generate(int requestId, std::string xml, bool rootDirty, bool probe)
{
    auto* result = new Result;
    {
        std::lock_guard<std::mutex> lock(g_generateMutex);
        const auto start = std::chrono::steady_clock::now();
        if (g_resetCacheRequested.exchange(false))
            g_cache.reset();
        if (g_forgetModelsRequested.exchange(false))
            engine::forgetParsedModels();
        std::unique_ptr<dust3d::MeshGenerator::GeneratedCacheContext> probeCache;
        if (probe) {
            probeCache = std::make_unique<dust3d::MeshGenerator::GeneratedCacheContext>();
            rootDirty = true;
        }
        g_seamCapture.clear();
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
            if (!probe && !g_cache)
                g_cache = std::make_unique<dust3d::MeshGenerator::GeneratedCacheContext>();
            generator.setGeneratedCacheContext(probe ? probeCache.get() : g_cache.get());
            generator.setId((uint64_t)requestId);
            generator.generate();
            if (!probe)
                buildPreviews(generator, *result);
            std::unique_ptr<dust3d::Object> object(generator.takeObject());
            if (object) {
                buildResult(*object, *result);
                result->ok = generator.isSuccessful() ? 1 : 2; // 2: partial (some parts failed)
                if (!probe) {
                    std::shared_ptr<const dust3d::Snapshot> generatedSnapshot(generator.takeSnapshot());
                    std::lock_guard<std::mutex> inputLock(g_textureInputMutex);
                    g_textureInput = { requestId, std::shared_ptr<const dust3d::Object>(std::move(object)), generatedSnapshot };
                }
            }
        } catch (const std::exception& e) {
            result->log = e.what();
            // A half-updated cache is not trustworthy; start clean next time.
            if (!probe)
                g_cache.reset();
        } catch (...) {
            result->log = "unknown exception";
            if (!probe)
                g_cache.reset();
        }
        result->seams = g_seamCapture.take();
        result->milliseconds = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
    }
    if (probe)
        MAIN_THREAD_ASYNC_EM_ASM({ Module.onProbed($0, $1); }, requestId, result);
    else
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
                    // Rig the UV-mapped object, as the desktop does (Document::generateRig).
                    auto rigged = engine::rig(*output->object, *input.snapshot, result->rigError);
                    if (rigged) {
                        buildRigResult(*output->object, *rigged, *result);
                        std::lock_guard<std::mutex> rigLock(g_rigMutex);
                        g_rig = { requestId, std::shared_ptr<const engine::RigOutput>(std::move(rigged)) };
                    }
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

void animate(int requestId, int jobId, std::string type, std::string params)
{
    RigState state;
    {
        std::lock_guard<std::mutex> lock(g_rigMutex);
        state = g_rig;
    }
    auto* result = new Result;
    const auto start = std::chrono::steady_clock::now();
    if (state.requestId != requestId || !state.rig) {
        result->ok = 3; // the rig asked for has been replaced (or there is none)
    } else {
        try {
            // As ExportAnimationWorker::process: parameters are the animation's attributes.
            dust3d::AnimationParams parameters;
            size_t at = 0;
            while (at < params.size()) { // "name=value\n" lines
                size_t end = params.find('\n', at);
                if (end == std::string::npos)
                    end = params.size();
                size_t eq = params.find('=', at);
                if (eq != std::string::npos && eq < end)
                    parameters.values[params.substr(at, eq - at)] = params.substr(eq + 1, end - eq - 1);
                at = end + 1;
            }
            dust3d::RigAnimationClip clip;
            if (dust3d::AnimationGenerator::generate(state.rig->rig, state.rig->inverseBind, clip, type, parameters)) {
                const auto& bones = state.rig->rig.bones;
                result->json = "{\"duration\":" + std::to_string(clip.durationSeconds) + ",\"loop\":" + (clip.loop ? "true" : "false")
                    + ",\"frames\":" + std::to_string(clip.frames.size()) + ",\"rootMotion\":" + jsonString(clip.rootMotion)
                    + ",\"movementSpeed\":" + std::to_string(clip.movementSpeed)
                    + ",\"movementDirection\":[" + std::to_string(clip.movementDirectionX) + "," + std::to_string(clip.movementDirectionZ) + "]"
                    + ",\"events\":[";
                for (size_t i = 0; i < clip.events.size(); ++i)
                    result->json += (i ? "," : "") + std::string("{\"name\":") + jsonString(clip.events[i].name) + ",\"time\":" + std::to_string(clip.events[i].time) + ",\"bone\":" + jsonString(clip.events[i].bone) + "}";
                result->json += "]}";
                result->matrices.reserve(clip.frames.size() * (1 + bones.size() * 16));
                for (const auto& frame : clip.frames) {
                    result->matrices.push_back(frame.time);
                    for (const auto& bone : bones) {
                        auto it = frame.boneWorldTransforms.find(bone.name);
                        appendMatrix(result->matrices, it == frame.boneWorldTransforms.end() ? dust3d::Matrix4x4() : it->second);
                    }
                }
                result->ok = 1;
            } else {
                result->log = "the animation generator does not support " + type + " on this rig";
            }
        } catch (const std::exception& e) {
            result->log = e.what();
        } catch (...) {
            result->log = "unknown exception";
        }
    }
    result->milliseconds = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
    MAIN_THREAD_ASYNC_EM_ASM({ Module.onAnimated($0, $1); }, jobId, result);
}

} // namespace

extern "C" {

// A rig template's XML (application/resources/rig_*.xml). Returns 0 if unusable.
EMSCRIPTEN_KEEPALIVE int d3_add_rig_template(const char* xml)
{
    return engine::addRigTemplate(xml) ? 1 : 0;
}

// The animation types and their parameters, as JSON (see rig.h).
EMSCRIPTEN_KEEPALIVE const char* d3_animation_catalog()
{
    return engine::animationCatalogJson().c_str();
}

// Generates animation `type` with `params` ("name=value" lines: the animation's
// attributes but id, name and type) on the rig of texture job `requestId`, on its own
// thread; Module.onAnimated(jobId, resultPtr) follows (status 3: that rig is gone).
EMSCRIPTEN_KEEPALIVE void d3_animate(int requestId, int jobId, const char* type, const char* params)
{
    std::thread(animate, requestId, jobId, std::string(type), std::string(params)).detach();
}

EMSCRIPTEN_KEEPALIVE uint32_t d3_result_skin_float_count(Result* r) { return (uint32_t)r->skinJoints.size(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_skin_joints(Result* r) { return r->skinJoints.data(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_skin_weights(Result* r) { return r->skinWeights.data(); }
EMSCRIPTEN_KEEPALIVE const char* d3_result_json(Result* r) { return r->json.c_str(); }
EMSCRIPTEN_KEEPALIVE uint32_t d3_result_matrix_float_count(Result* r) { return (uint32_t)r->matrices.size(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_matrices(Result* r) { return r->matrices.data(); }
EMSCRIPTEN_KEEPALIVE float d3_result_ground_offset(Result* r) { return r->groundOffset; }
EMSCRIPTEN_KEEPALIVE const char* d3_result_rig_error(Result* r) { return r->rigError.c_str(); }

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
    std::thread(generate, requestId, std::string(xml), rootDirty != 0, false).detach();
}

// Generates the snapshot from scratch, in a cache of its own, and calls
// Module.onProbed(requestId, resultPtr): the mesh, and the core's seam report
// (d3_result_seams). The live document's cache, texture and rig are left alone.
EMSCRIPTEN_KEEPALIVE void d3_probe(int requestId, const char* xml)
{
    std::thread(generate, requestId, std::string(xml), true, true).detach();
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
EMSCRIPTEN_KEEPALIVE const char* d3_result_seams(Result* r) { return r->seams.c_str(); }
EMSCRIPTEN_KEEPALIVE const char* d3_result_preview_json(Result* r) { return r->previewJson.c_str(); }
EMSCRIPTEN_KEEPALIVE uint32_t d3_result_preview_float_count(Result* r) { return (uint32_t)r->previewFloats.size(); }
EMSCRIPTEN_KEEPALIVE float* d3_result_preview_floats(Result* r) { return r->previewFloats.data(); }
EMSCRIPTEN_KEEPALIVE uint32_t d3_result_preview_index_count(Result* r) { return (uint32_t)r->previewIndices.size(); }
EMSCRIPTEN_KEEPALIVE uint32_t* d3_result_preview_indices(Result* r) { return r->previewIndices.data(); }
EMSCRIPTEN_KEEPALIVE void d3_result_free(Result* r) { delete r; }

} // extern "C"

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
};

void buildResult(dust3d::Object& object, Result& result)
{
    const auto* vertexNormals = object.triangleVertexNormals();
    const size_t triangleCount = object.triangles.size();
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
        try {
            auto* snapshot = new dust3d::Snapshot;
            dust3d::loadSnapshotFromXmlString(snapshot, xml.data()); // rapidxml parses in place
            // The root component has no element in the XML to carry __dirty.
            snapshot->rootComponent["__dirty"] = rootDirty ? "true" : "false";
            dust3d::MeshGenerator generator(snapshot); // takes ownership of snapshot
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

} // namespace

extern "C" {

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

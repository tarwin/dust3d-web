// Imported models (part target ImportedModel): the .glb files a document carries,
// parsed by the desktop app's GlbReader (compiled unmodified against engine/qtshim)
// and handed to the core as MeshGenerator::setImportedModelData, as the desktop's
// MeshGenerator::parseImportedModelData does. A model's own texture becomes the colour
// image of the part's component.
//
// Also: the table of images JS decoded ahead of time, which QImage::fromData reads.

#include "texture.h"

#include "glb_reader.h"
#include "image_forever.h"

#include <map>
#include <mutex>

namespace {

uint64_t fnv1a(const uint8_t* data, size_t size)
{
    uint64_t hash = 1469598103934665603ull;
    for (size_t i = 0; i < size; ++i)
        hash = (hash ^ data[i]) * 1099511628211ull;
    return hash ^ (uint64_t)size;
}

// Short holds only (the runtime thread adds; generation threads read).
std::mutex g_mutex;
std::map<uint64_t, QImage> g_decoded; // by fnv1a of the encoded bytes
std::map<std::string, std::vector<uint8_t>> g_models; // .glb bytes by importedModelId

// Parsed models; read and written only on generation threads, under the engine's
// generation mutex. Parsing is the slow part, so it happens once per model.
struct Parsed {
    dust3d::MeshGenerator::ImportedModelData data;
    dust3d::Uuid textureId; // in ImageForever; null when the model has no texture
};
std::map<std::string, Parsed> g_parsed;

}

QImage QImage::fromData(const uchar* data, int size, const char*)
{
    if (!data || size <= 0)
        return QImage();
    std::lock_guard<std::mutex> lock(g_mutex);
    auto it = g_decoded.find(fnv1a(data, (size_t)size));
    return it == g_decoded.end() ? QImage() : it->second;
}

namespace engine {

void addDecodedImage(const uint8_t* encoded, size_t encodedSize, const uint8_t* rgba, int width, int height)
{
    QImage image(width, height, QImage::Format_ARGB32);
    for (int y = 0; y < height; ++y)
        for (int x = 0; x < width; ++x) {
            const uint8_t* p = rgba + ((size_t)y * width + x) * 4;
            image.setPixel(x, y, qRgba(p[0], p[1], p[2], p[3]));
        }
    std::lock_guard<std::mutex> lock(g_mutex);
    g_decoded[fnv1a(encoded, encodedSize)] = std::move(image);
}

void addModel(const std::string& id, const uint8_t* glb, size_t size)
{
    std::lock_guard<std::mutex> lock(g_mutex);
    g_models[id].assign(glb, glb + size);
}

void clearModels()
{
    std::lock_guard<std::mutex> lock(g_mutex);
    g_models.clear();
    g_decoded.clear();
    // g_parsed is the generation threads'; they notice models that are gone.
}

std::map<std::string, dust3d::MeshGenerator::ImportedModelData> importedModels(dust3d::Snapshot& snapshot)
{
    std::map<std::string, dust3d::MeshGenerator::ImportedModelData> result;
    std::map<std::string, std::string> componentOfPart;
    for (const auto& it : snapshot.components) {
        auto type = it.second.find("linkDataType");
        auto data = it.second.find("linkData");
        if (type != it.second.end() && type->second == "partId" && data != it.second.end())
            componentOfPart[data->second] = it.first;
    }
    for (const auto& part : snapshot.parts) {
        auto target = part.second.find("target");
        auto modelIdIt = part.second.find("importedModelId");
        if (target == part.second.end() || target->second != "ImportedModel" || modelIdIt == part.second.end())
            continue;
        const std::string& modelId = modelIdIt->second;
        auto parsed = g_parsed.find(modelId);
        if (parsed == g_parsed.end()) {
            std::vector<uint8_t> bytes;
            {
                std::lock_guard<std::mutex> lock(g_mutex);
                auto model = g_models.find(modelId);
                if (model == g_models.end())
                    continue;
                bytes = model->second;
            }
            Parsed entry;
            QImage textureImage;
            if (!GlbReader::read(QByteArray((const char*)bytes.data(), (int)bytes.size()), entry.data, &textureImage))
                continue;
            if (!textureImage.isNull()) {
                entry.textureId = ImageForever::add(&textureImage);
                keepImage(entry.textureId);
            }
            parsed = g_parsed.emplace(modelId, std::move(entry)).first;
        }
        result[modelId] = parsed->second.data;
        if (!parsed->second.textureId.isNull()) {
            auto component = componentOfPart.find(part.first);
            if (component != componentOfPart.end())
                snapshot.components[component->second]["colorImageId"] = parsed->second.textureId.toString();
        }
    }
    return result;
}

void forgetParsedModels()
{
    for (const auto& it : g_parsed)
        if (!it.second.textureId.isNull())
            ImageForever::remove(it.second.textureId);
    g_parsed.clear();
}

}

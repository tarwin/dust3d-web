// Texture generation: the desktop app's UvMapGenerator (compiled unmodified from
// vendor/dust3d/application/sources against engine/qtshim), the image store it reads,
// and the conversion of its images to RGBA for the browser.

#include "texture.h"

#include "image_forever.h"
#include "uv_map_generator.h"

#include <map>
#include <memory>
#include <mutex>

// UvMapGenerator declares a Qt signal; nothing listens in the engine.
void UvMapGenerator::finished() { }

// ---------------------------------------------------------------------------------
// ImageForever

namespace {
std::mutex g_imagesMutex;
std::map<dust3d::Uuid, std::unique_ptr<QImage>> g_images;
}

const QImage* ImageForever::get(const dust3d::Uuid& id)
{
    std::lock_guard<std::mutex> lock(g_imagesMutex);
    auto it = g_images.find(id);
    return it == g_images.end() ? nullptr : it->second.get();
}

dust3d::Uuid ImageForever::add(const QImage* image, dust3d::Uuid toId)
{
    if (!image)
        return dust3d::Uuid();
    if (toId.isNull())
        toId = dust3d::Uuid::createUuid();
    std::lock_guard<std::mutex> lock(g_imagesMutex);
    g_images[toId] = std::make_unique<QImage>(*image);
    return toId;
}

void ImageForever::remove(const dust3d::Uuid& id)
{
    std::lock_guard<std::mutex> lock(g_imagesMutex);
    g_images.erase(id);
}

void ImageForever::retainOnly(const std::set<dust3d::Uuid>& keep)
{
    std::lock_guard<std::mutex> lock(g_imagesMutex);
    for (auto it = g_images.begin(); it != g_images.end();)
        it = keep.count(it->first) ? std::next(it) : g_images.erase(it);
}

// ---------------------------------------------------------------------------------

namespace engine {

namespace {
    std::mutex g_assetIdsMutex;
    std::set<dust3d::Uuid> g_assetIds; // images from the document (not generated)

    TextureImage toRgba(const QImage* image)
    {
        TextureImage out;
        if (!image || image->isNull())
            return out;
        out.width = image->width();
        out.height = image->height();
        out.rgba.resize((size_t)out.width * out.height * 4);
        for (int y = 0; y < out.height; ++y) {
            for (int x = 0; x < out.width; ++x) {
                const QRgb p = image->pixel(x, y);
                uint8_t* o = &out.rgba[((size_t)y * out.width + x) * 4];
                o[0] = (uint8_t)qRed(p);
                o[1] = (uint8_t)qGreen(p);
                o[2] = (uint8_t)qBlue(p);
                o[3] = (uint8_t)qAlpha(p);
            }
        }
        return out;
    }
}

void addImage(const std::string& id, const uint8_t* rgba, int width, int height)
{
    QImage image(width, height, QImage::Format_ARGB32);
    for (int y = 0; y < height; ++y)
        for (int x = 0; x < width; ++x) {
            const uint8_t* p = rgba + ((size_t)y * width + x) * 4;
            image.setPixel(x, y, qRgba(p[0], p[1], p[2], p[3]));
        }
    dust3d::Uuid uuid(id);
    ImageForever::add(&image, uuid);
    std::lock_guard<std::mutex> lock(g_assetIdsMutex);
    g_assetIds.insert(uuid);
}

void keepImage(const dust3d::Uuid& id)
{
    std::lock_guard<std::mutex> lock(g_assetIdsMutex);
    g_assetIds.insert(id);
}

void clearImages()
{
    {
        std::lock_guard<std::mutex> lock(g_assetIdsMutex);
        g_assetIds.clear();
    }
    ImageForever::retainOnly({});
}

std::unique_ptr<TextureOutput> generateTexture(const dust3d::Object& object, const dust3d::Snapshot& snapshot, int maxAtlasSize)
{
    auto snapshotCopy = std::make_unique<dust3d::Snapshot>(snapshot);
    if (maxAtlasSize > 0) {
        // The document's atlas (canvas textureSize, 4096 when unset), at most maxAtlasSize.
        int size = 4096;
        auto it = snapshotCopy->canvas.find("textureSize");
        if (it != snapshotCopy->canvas.end() && !it->second.empty())
            size = std::atoi(it->second.c_str());
        snapshotCopy->canvas["textureSize"] = std::to_string(std::max(64, std::min(size, maxAtlasSize)));
    }
    UvMapGenerator generator(std::make_unique<dust3d::Object>(object), std::move(snapshotCopy));
    generator.generate();

    auto output = std::make_unique<TextureOutput>();
    output->alphaEnabled = generator.hasTransparencySettings();
    auto color = generator.takeResultTextureColorImage();
    auto normal = generator.takeResultTextureNormalImage();
    auto metalness = generator.takeResultTextureMetalnessImage();
    auto roughness = generator.takeResultTextureRoughnessImage();
    auto occlusion = generator.takeResultTextureAmbientOcclusionImage();
    auto emissive = generator.takeResultTextureEmissiveImage();
    output->color = toRgba(color.get());
    output->normal = toRgba(normal.get());
    // glTF's packing: occlusion R, roughness G, metalness B (as the desktop's exporter)
    std::unique_ptr<QImage> orm(UvMapGenerator::combineMetalnessRoughnessAmbientOcclusionImages(metalness.get(), roughness.get(), occlusion.get()));
    output->orm = toRgba(orm.get());
    output->hasMetalness = metalness != nullptr;
    output->hasRoughness = roughness != nullptr;
    output->hasOcclusion = occlusion != nullptr;
    output->emissive = toRgba(emissive.get());
    output->object.reset(generator.takeObject().release());

    // Forget the seam gradients this run added; keep the document's images.
    std::set<dust3d::Uuid> keep;
    {
        std::lock_guard<std::mutex> lock(g_assetIdsMutex);
        keep = g_assetIds;
    }
    ImageForever::retainOnly(keep);
    return output;
}

} // namespace engine

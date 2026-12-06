// Texture generation for the engine (see texture.cc). No Qt types here: engine.cc
// includes this without the Qt stand-in.
#pragma once

#include <dust3d/base/object.h>
#include <dust3d/base/snapshot.h>
#include <dust3d/mesh/mesh_generator.h>

#include <cstdint>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace engine {

struct TextureImage {
    int width = 0;
    int height = 0;
    std::vector<uint8_t> rgba; // rows top first (glTF's UV origin)
};

struct TextureOutput {
    std::unique_ptr<dust3d::Object> object; // with triangleVertexUvs
    TextureImage color;
    TextureImage normal; // empty when the model has no surface detail
    TextureImage orm; // occlusion R, roughness G, metalness B; empty when none set
    bool hasMetalness = false;
    bool hasRoughness = false;
    bool hasOcclusion = false;
    TextureImage emissive;
    bool alphaEnabled = false;
};

// Registers a document image (a component's colorImageId), RGBA rows top first.
void addImage(const std::string& id, const uint8_t* rgba, int width, int height);
void clearImages();
// Keeps an image of ImageForever across texture generations (which drop the rest).
void keepImage(const dust3d::Uuid& id);

// An encoded image (PNG/JPEG inside a .glb) and its pixels, decoded by JS: what
// QImage::fromData returns for those bytes. RGBA rows top first.
void addDecodedImage(const uint8_t* encoded, size_t encodedSize, const uint8_t* rgba, int width, int height);
// A document's imported model (.glb bytes), by importedModelId. Copied.
void addModel(const std::string& id, const uint8_t* glb, size_t size);
// Drops the models and decoded images (a new document).
void clearModels();

// On a generation thread (under the generation mutex): the parsed imported models the
// snapshot's parts use, for MeshGenerator::setImportedModelData. Sets the colorImageId
// of the component of each part whose model has a texture, as the desktop does.
std::map<std::string, dust3d::MeshGenerator::ImportedModelData> importedModels(dust3d::Snapshot& snapshot);
// On a generation thread: forget parsed models (after clearModels).
void forgetParsedModels();

// UV-unwraps and textures a generated object, as the desktop does after each mesh.
// maxAtlasSize > 0 caps the atlas side (the document's textureSize, 4096 when unset).
std::unique_ptr<TextureOutput> generateTexture(const dust3d::Object& object, const dust3d::Snapshot& snapshot, int maxAtlasSize);

}

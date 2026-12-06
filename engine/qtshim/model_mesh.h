// Stand-in for application/sources/model_mesh.h: the texture generator hands its
// images to a ModelMesh for the desktop viewport. The engine reads the images and
// UV-mapped Object from the generator directly; this only keeps what it is given.
#ifndef DUST3D_APPLICATION_MODEL_MESH_H_
#define DUST3D_APPLICATION_MODEL_MESH_H_
#include "qtshim.h"
#include <dust3d/base/object.h>
#include <memory>

class ModelMesh {
public:
    explicit ModelMesh(dust3d::Object&) { }
    void setTextureImage(QImage* image) { m_texture.reset(image); }
    void setNormalMapImage(QImage* image) { m_normal.reset(image); }
    void setMetalnessRoughnessAmbientOcclusionMapImage(QImage* image) { m_orm.reset(image); }
    void setHasMetalnessInImage(bool) { }
    void setHasRoughnessInImage(bool) { }
    void setHasAmbientOcclusionInImage(bool) { }

private:
    std::unique_ptr<QImage> m_texture, m_normal, m_orm;
};
#endif

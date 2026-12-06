// Stand-in for application/sources/image_forever.h: the process-wide image store the
// texture generator reads component images from (and adds seam gradients to).
// Implemented in engine/src/texture.cc.
#ifndef DUST3D_APPLICATION_IMAGE_FOREVER_H_
#define DUST3D_APPLICATION_IMAGE_FOREVER_H_
#include "qtshim.h"
#include <dust3d/base/uuid.h>
#include <set>

class ImageForever {
public:
    static const QImage* get(const dust3d::Uuid& id);
    static dust3d::Uuid add(const QImage* image, dust3d::Uuid toId = dust3d::Uuid());
    static void remove(const dust3d::Uuid& id);
    // (engine only) drop every image not in `keep`: the gradients a generation added.
    static void retainOnly(const std::set<dust3d::Uuid>& keep);
};
#endif

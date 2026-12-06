// Force-included into the core when DUST3D_LOG is OFF (see CMakeLists.txt).
// Upstream's dust3dDebug macro is #ifndef-guarded, so defining it first swallows
// the core's std::cout logging, which in the browser is proxied line by line to
// the console and slows generation. The stream expression is still type-checked
// but never evaluated. (Dangling-else safe: `if (c) dust3dDebug << x; else ...`
// still binds the outer else to the outer if.)
#pragma once
#include <dust3d/base/debug.h>
#ifdef dust3dDebug
#undef dust3dDebug
#endif
#define dust3dDebug \
    if (true) {     \
    } else          \
        dust3d::Debug()

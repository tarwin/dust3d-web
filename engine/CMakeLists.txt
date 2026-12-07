cmake_minimum_required(VERSION 3.20)
project(dust3d_engine C CXX)

# Build with:  emcmake cmake -S engine -B build/engine -DCMAKE_BUILD_TYPE=Release && cmake --build build/engine -j
if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure with emcmake (Emscripten).")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(DUST3D_ROOT ${CMAKE_CURRENT_SOURCE_DIR}/../vendor/dust3d)
set(WEB_PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/../public/engine)

# The upstream core is plain C++ (no Qt): every .cc under dust3d/, plus the vendored
# AutoRemesher core and the triangle intersection test. Same set the Qt app compiles.
file(GLOB_RECURSE CORE_SOURCES CONFIGURE_DEPENDS
  ${DUST3D_ROOT}/dust3d/*.cc
  ${DUST3D_ROOT}/third_party/autoremesher/*.cpp)
list(APPEND CORE_SOURCES ${DUST3D_ROOT}/third_party/GuigueDevillers03/tri_tri_intersect.c)

# Upstream relies on headers that desktop standard libraries happen to pull in
# transitively; Emscripten's libc++ does not. Force them in rather than patch vendor/.
set_source_files_properties(
  ${DUST3D_ROOT}/third_party/autoremesher/thirdparty/isotropicremesher/isotropichalfedgemesh.cpp
  PROPERTIES COMPILE_OPTIONS "-include;iterator")

set(COMMON_FLAGS -pthread -fwasm-exceptions)

add_library(dust3d_core STATIC ${CORE_SOURCES})
target_include_directories(dust3d_core PUBLIC
  # The TBB stand-in must come before anything else named tbb (see autoremesher README)
  ${DUST3D_ROOT}/third_party/autoremesher/tbbshim
  ${DUST3D_ROOT}
  ${DUST3D_ROOT}/third_party
  ${DUST3D_ROOT}/third_party/rapidxml-1.13
  ${DUST3D_ROOT}/third_party/earcut.hpp/include
  ${DUST3D_ROOT}/third_party/autoremesher/include
  ${DUST3D_ROOT}/third_party/autoremesher/thirdparty/isotropicremesher
  ${DUST3D_ROOT}/third_party/eigen)
target_compile_definitions(dust3d_core PUBLIC _USE_MATH_DEFINES $<$<CONFIG:Release>:NDEBUG>)
target_compile_options(dust3d_core PUBLIC ${COMMON_FLAGS} -Wno-deprecated-declarations)

option(DUST3D_LOG "Keep the core's debug logging (std::cout, std::cerr)" OFF)
if(NOT DUST3D_LOG)
  target_compile_options(dust3d_core PRIVATE
    "$<$<COMPILE_LANGUAGE:CXX>:SHELL:-include ${CMAKE_CURRENT_SOURCE_DIR}/src/quiet_debug.h>")
endif()

# The desktop app's texture generator, compiled unmodified against a stand-in for the
# bit of Qt it uses (engine/qtshim). Copied first so its "model_mesh.h" and
# "image_forever.h" includes find the stand-ins rather than the real app headers.
# This library (shim, image store, imported models) is the only code that sees Qt names.
set(APP_SOURCES ${DUST3D_ROOT}/application/sources)
configure_file(${APP_SOURCES}/uv_map_generator.cc ${CMAKE_BINARY_DIR}/app/uv_map_generator.cc COPYONLY)
configure_file(${APP_SOURCES}/uv_map_generator.h ${CMAKE_BINARY_DIR}/app/uv_map_generator.h COPYONLY)
# And its .glb reader, for imported models.
configure_file(${APP_SOURCES}/glb_reader.cc ${CMAKE_BINARY_DIR}/app/glb_reader.cc COPYONLY)
configure_file(${APP_SOURCES}/glb_reader.h ${CMAKE_BINARY_DIR}/app/glb_reader.h COPYONLY)
# And the animation parameter table (labels, ranges) the desktop's animation panel uses.
configure_file(${APP_SOURCES}/animation_parameter_table.h ${CMAKE_BINARY_DIR}/app/animation_parameter_table.h COPYONLY)
add_library(dust3d_texture STATIC
  ${CMAKE_BINARY_DIR}/app/uv_map_generator.cc
  ${CMAKE_BINARY_DIR}/app/glb_reader.cc
  src/texture.cc
  src/imported.cc
  src/rig.cc)
target_include_directories(dust3d_texture PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/qtshim ${CMAKE_BINARY_DIR}/app
  ${DUST3D_ROOT}/application/third_party/json)
target_link_libraries(dust3d_texture PUBLIC dust3d_core)
if(NOT DUST3D_LOG)
  target_compile_options(dust3d_texture PRIVATE
    "$<$<COMPILE_LANGUAGE:CXX>:SHELL:-include ${CMAKE_CURRENT_SOURCE_DIR}/src/quiet_debug.h>")
endif()

set(ENGINE_LINK_OPTIONS
  ${COMMON_FLAGS}
  --no-entry
  -sMODULARIZE=1
  -sEXPORT_ES6=1
  -sEXPORT_NAME=createDust3dEngine
  -sALLOW_MEMORY_GROWTH=1
  -sINITIAL_MEMORY=256MB
  -sMAXIMUM_MEMORY=4GB
  -sSTACK_SIZE=4MB
  -sDEFAULT_PTHREAD_STACK_SIZE=4MB
  -sPTHREAD_POOL_SIZE_STRICT=0
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,HEAPU32,UTF8ToString,stringToNewUTF8
  -sEXPORTED_FUNCTIONS=_malloc,_free
  $<$<CONFIG:Release>:-O3>
  $<$<CONFIG:Debug>:-sASSERTIONS=2 -g>)

# Browser build. The module's main runtime thread is a dedicated Web Worker
# (src/engine/engine.worker.ts), never the page.
add_executable(dust3d-engine src/engine.cc)
target_include_directories(dust3d-engine PRIVATE src)
target_link_libraries(dust3d-engine PRIVATE dust3d_texture)
set_target_properties(dust3d-engine PROPERTIES SUFFIX ".mjs" RUNTIME_OUTPUT_DIRECTORY ${WEB_PUBLIC})
target_link_options(dust3d-engine PRIVATE ${ENGINE_LINK_OPTIONS}
  -sENVIRONMENT=worker
  # Workers made up front, one per core. Generation runs on its own pthread and leaves
  # the runtime thread free, so the pool can still grow past this when the core's
  # nested parallel_for asks for more threads (see engine.cc).
  -sPTHREAD_POOL_SIZE=navigator.hardwareConcurrency)

# Node build of the same engine, for the headless model tests (tools/test-models.mjs).
add_executable(dust3d-engine-node src/engine.cc)
if(DUST3D_LOG)
  target_compile_definitions(dust3d-engine PRIVATE DUST3D_LOG)
  target_compile_definitions(dust3d-engine-node PRIVATE DUST3D_LOG)
endif()
target_include_directories(dust3d-engine-node PRIVATE src)
target_link_libraries(dust3d-engine-node PRIVATE dust3d_texture)
set_target_properties(dust3d-engine-node PROPERTIES SUFFIX ".mjs"
  RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/node)
target_link_options(dust3d-engine-node PRIVATE ${ENGINE_LINK_OPTIONS}
  -sENVIRONMENT=node
  -sPTHREAD_POOL_SIZE=8)

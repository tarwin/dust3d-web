// Rigging and animation for the engine: the desktop's RigGeneratorWorker and
// AnimationPreviewWorker/ExportAnimationWorker steps, on the core's RigGenerator and
// AnimationGenerator. No Qt.
#pragma once

#include <dust3d/animation/animation_generator.h>
#include <dust3d/base/object.h>
#include <dust3d/base/snapshot.h>
#include <dust3d/rig/rig_generator.h>

#include <map>
#include <memory>
#include <string>
#include <vector>

namespace engine {

// A rig template (application/resources/rig_*.xml), registered by its type attribute.
// Parsed as Document::loadRigFromXml does. Returns false when it has no type.
bool addRigTemplate(const char* xml);

struct RigOutput {
    dust3d::RigStructure rig; // the actual rig (bone positions from the model)
    std::map<std::string, dust3d::Matrix4x4> restWorld;
    std::map<std::string, dust3d::Matrix4x4> inverseBind;
    float groundOffset = 0; // added to every vertex's y (and the bones') to stand on y = 0
};

// The animation types (animation::clipCatalog) with their timing and the parameters the
// desktop's animation panel offers for each (application/sources/animation_parameter_table.h):
// {"types":{"BirdWalk":{"rig":"Bird","alias":false,"duration":..,"samples":..,"loop":..,
//   "parameters":[{"name","label","min","max","step","default"}...]}...}}
const std::string& animationCatalogJson();

// Rigs `object` (UV-mapped, as the desktop rigs) in place when the snapshot's canvas names
// a registered rigType. Null when the model is not rigged or rigging failed (`error` says).
std::unique_ptr<RigOutput> rig(dust3d::Object& object, const dust3d::Snapshot& snapshot, std::string& error);

}

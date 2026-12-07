#include "rig.h"

#include "animation_parameter_table.h"

#include <rapidxml.hpp>

#include <cstdio>
#include <cstdlib>
#include <mutex>

namespace engine {

namespace {
    std::mutex g_templatesMutex; // short holds only
    std::map<std::string, dust3d::RigStructure> g_templates;

    std::string attribute(rapidxml::xml_node<>* node, const char* name)
    {
        auto* a = node ? node->first_attribute(name) : nullptr;
        return a ? std::string(a->value(), a->value_size()) : std::string();
    }

    float number(rapidxml::xml_node<>* node, const char* name)
    {
        return (float)std::atof(attribute(node, name).c_str());
    }
}

bool addRigTemplate(const char* xml)
{
    std::string text(xml); // rapidxml parses in place
    dust3d::RigStructure rig;
    try {
        rapidxml::xml_document<> doc;
        doc.parse<0>(text.data());
        auto* rigElement = doc.first_node("rig");
        if (!rigElement)
            return false;
        rig.type = attribute(rigElement, "type");
        if (auto* description = rigElement->first_node("description"))
            rig.description = std::string(description->value(), description->value_size());
        for (auto* boneElement = rigElement->first_node("bone"); boneElement; boneElement = boneElement->next_sibling("bone")) {
            dust3d::RigNode bone;
            bone.name = attribute(boneElement, "name");
            bone.parent = attribute(boneElement, "parent");
            auto* position = boneElement->first_node("position");
            bone.posX = number(position, "x");
            bone.posY = number(position, "y");
            bone.posZ = number(position, "z");
            auto* end = boneElement->first_node("endPosition");
            bone.endX = number(end, "x");
            bone.endY = number(end, "y");
            bone.endZ = number(end, "z");
            rig.bones.push_back(bone);
        }
    } catch (...) {
        return false;
    }
    if (rig.type.empty())
        return false;
    std::lock_guard<std::mutex> lock(g_templatesMutex);
    g_templates[rig.type] = std::move(rig);
    return true;
}

namespace {
    std::string quoted(const std::string& s)
    {
        std::string out = "\"";
        for (char c : s) {
            if (c == '"' || c == '\\')
                out += '\\';
            out += c;
        }
        return out + "\"";
    }

    std::string number(double v)
    {
        char buffer[32];
        std::snprintf(buffer, sizeof(buffer), "%.6g", v);
        return buffer;
    }
}

const std::string& animationCatalogJson()
{
    static const std::string json = [] {
        std::string out = "{\"types\":{";
        bool first = true;
        for (const auto& [type, clip] : dust3d::animation::clipCatalog()) {
            out += (first ? "" : ",") + quoted(type) + ":{\"rig\":" + quoted(clip.rig) + ",\"alias\":" + (clip.alias ? "true" : "false")
                + ",\"duration\":" + number(clip.duration) + ",\"samples\":" + std::to_string(clip.samples)
                + ",\"loop\":" + (clip.loop ? "true" : "false") + ",\"parameters\":[";
            first = false;
            bool firstParameter = true;
            for (const auto& def : getAnimationParameterDefs(type)) {
                const double low = def.toParam(def.sliderMin), high = def.toParam(def.sliderMax);
                out += (firstParameter ? "" : ",") + std::string("{\"name\":") + quoted(def.paramName) + ",\"label\":" + quoted(def.displayName)
                    + ",\"min\":" + number(std::min(low, high)) + ",\"max\":" + number(std::max(low, high))
                    + ",\"step\":" + number(std::abs(def.toParam(1) - def.toParam(0))) + ",\"default\":" + number(def.defaultParamValue) + "}";
                firstParameter = false;
            }
            out += "]}";
        }
        return out + "}}";
    }();
    return json;
}

std::unique_ptr<RigOutput> rig(dust3d::Object& object, const dust3d::Snapshot& snapshot, std::string& error)
{
    auto typeIt = snapshot.canvas.find("rigType");
    if (typeIt == snapshot.canvas.end() || typeIt->second.empty() || typeIt->second == "None")
        return nullptr;
    dust3d::RigStructure templateRig;
    {
        std::lock_guard<std::mutex> lock(g_templatesMutex);
        auto it = g_templates.find(typeIt->second);
        if (it == g_templates.end()) {
            error = "no rig template for " + typeIt->second;
            return nullptr;
        }
        templateRig = it->second;
    }
    if (templateRig.bones.empty() || object.vertices.empty())
        return nullptr;
    auto eyelids = snapshot.canvas.find("headHasEyelids");
    templateRig.headHasEyelids = eyelids != snapshot.canvas.end() && dust3d::String::isTrue(eyelids->second);

    // As RigGeneratorWorker::process.
    dust3d::RigGenerator generator;
    auto output = std::make_unique<RigOutput>();
    if (!generator.generateRig(&snapshot, templateRig, output->rig)) {
        error = generator.getErrorMessage();
        return nullptr;
    }
    const double yBefore = object.vertices[0].y();
    generator.applyRigBindings(&object, &snapshot, &output->rig);
    if (output->rig.headHasEyelids)
        generator.generateEyelidBones(&object, &snapshot, output->rig);
    output->groundOffset = (float)(object.vertices[0].y() - yBefore);

    if (!generator.computeBoneWorldTransforms(output->rig, output->restWorld)
        || !generator.computeBoneInverseBindMatrices(output->rig, output->inverseBind)) {
        error = generator.getErrorMessage();
        return nullptr;
    }
    return output;
}

}

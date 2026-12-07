// The rig templates the desktop app ships (vendor/dust3d/application/resources/rig_*.xml):
// rig types and their bone names, for assigning bones to edges. The engine reads the
// same files for rigging (engine.worker.ts).

// Document::rigTemplateFiles order
const RIG_ORDER = ['Biped', 'Quadruped', 'Bird', 'Fish', 'Insect', 'Snake', 'Spider'];

const sources = Object.values(
  import.meta.glob('../vendor/dust3d/application/resources/rig_*.xml', { query: '?raw', import: 'default', eager: true }),
) as string[];

export interface RigTemplate {
  type: string;
  description: string;
  bones: { name: string; parent: string }[];
}

const attribute = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

/** By rig type, in the desktop's order. */
export const rigTemplates: Map<string, RigTemplate> = new Map(
  sources
    .map((xml) => {
      const type = attribute(/<rig\b[^>]*>/.exec(xml)?.[0] ?? '', 'type');
      const description = /<description>([^<]*)<\/description>/.exec(xml)?.[1]?.trim() ?? '';
      const bones = [...xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<bone\b[^>]*>/g)].map((m) => ({
        name: attribute(m[0], 'name'),
        parent: attribute(m[0], 'parent'),
      }));
      return { type, description, bones };
    })
    .filter((t) => t.type)
    .sort((a, b) => RIG_ORDER.indexOf(a.type) - RIG_ORDER.indexOf(b.type))
    .map((t) => [t.type, t]),
);


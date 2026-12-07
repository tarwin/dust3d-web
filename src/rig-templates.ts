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
  /** in tree order; head and tail in the template's own space (y up, about 2 tall) */
  bones: { name: string; parent: string; head: [number, number, number]; tail: [number, number, number] }[];
}

const attribute = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

/** By rig type, in the desktop's order. */
export const rigTemplates: Map<string, RigTemplate> = new Map(
  sources
    .map((xml) => {
      const type = attribute(/<rig\b[^>]*>/.exec(xml)?.[0] ?? '', 'type');
      const description = /<description>([^<]*)<\/description>/.exec(xml)?.[1]?.trim() ?? '';
      const point = (tag: string | undefined): [number, number, number] =>
        tag ? [Number(attribute(tag, 'x')), Number(attribute(tag, 'y')), Number(attribute(tag, 'z'))] : [0, 0, 0];
      const bones = [...xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<bone\b[^>]*>([\s\S]*?)<\/bone>/g)].map((m) => ({
        name: attribute(m[0], 'name'),
        parent: attribute(m[0], 'parent'),
        head: point(/<position\b[^>]*>/.exec(m[1])?.[0]),
        tail: point(/<endPosition\b[^>]*>/.exec(m[1])?.[0]),
      }));
      return { type, description, bones };
    })
    .filter((t) => t.type)
    .sort((a, b) => RIG_ORDER.indexOf(a.type) - RIG_ORDER.indexOf(b.type))
    .map((t) => [t.type, t]),
);


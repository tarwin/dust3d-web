// Reads one of the desktop app's rig templates (application/resources/rig_*.xml): the
// rig type, its description and its bones. Plain code (no Vite), shared with Node tools.

export interface RigTemplate {
  type: string;
  description: string;
  /** in tree order; head and tail in the template's own space (y up, about 2 tall) */
  bones: { name: string; parent: string; head: [number, number, number]; tail: [number, number, number] }[];
}

/** Document::rigTemplateFiles order */
export const RIG_ORDER = ['Biped', 'Quadruped', 'Bird', 'Fish', 'Insect', 'Snake', 'Spider'];

const attribute = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

export function parseRigTemplate(xml: string): RigTemplate {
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
}

/** Templates by rig type, in the desktop's order. */
export function rigTemplateMap(sources: string[]): Map<string, RigTemplate> {
  return new Map(
    sources
      .map(parseRigTemplate)
      .filter((t) => t.type)
      .sort((a, b) => RIG_ORDER.indexOf(a.type) - RIG_ORDER.indexOf(b.type))
      .map((t) => [t.type, t]),
  );
}

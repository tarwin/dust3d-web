// Variants: a spec that names its base and lists only what differs. A port of upstream
// Dust3D's resolve_extends (tools/agent_modeling/dust3d_agent/spec.py, MIT). The same
// operations patch the open document's spec (the patch_model tool).
//
//   {"extends": "wolf.json", "name": "hell_hound",
//    "recolor": {"#6f6a63": "#3a2320"},          every colour equal to a key (case-insensitive)
//    "remove": ["mane"],                          parts or groups, by name
//    "override": {"tail": {"color": "#1a1412"}},  replace fields of a part or group, by name
//    "add": [{"name": "horn", ...}],              extra parts, appended at the top level
//    "addTo": {"body": [{"name": "bust", ...}]},  extra children appended to a named group
//    "scale": 1.3}                                every node and radius
//
// Other top-level keys (name, rig, defaults, animations, ...) replace the base's.

import { SpecError } from './model.ts';
import type { Json, JsonObject } from './model.ts';
import { ShapeError, expandShapes } from './shapes.ts';

export const VARIANT_KEYS = ['extends', 'recolor', 'remove', 'override', 'add', 'addTo', 'scale'];

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T extends Json>(v: T): T => JSON.parse(JSON.stringify(v));

/** Every entry of a parts list, depth first (groups, stitch members). */
function* entries(items: Json[]): Generator<JsonObject> {
  for (const e of items) {
    if (!isObject(e)) continue;
    yield e;
    for (const key of ['group', 'lines', 'loops']) {
      const list = e[key];
      if (Array.isArray(list)) yield* entries(list);
    }
  }
}

/** The base with a variant's operations applied (the base is not changed). */
export function applyVariant(base: JsonObject, variant: JsonObject, baseLabel = 'the model'): JsonObject {
  const out = clone(base);
  let parts: Json[] = Array.isArray(out.parts) ? out.parts : [];

  const remove = new Set(Array.isArray(variant.remove) ? variant.remove.map(String) : []);
  if (remove.size) {
    const known = new Set([...entries(parts)].map((e) => String(e.name)));
    const missing = [...remove].filter((n) => !known.has(n)).sort();
    if (missing.length) throw new SpecError(`remove: no part or group named ${missing.join(', ')} in ${baseLabel}`);
    const prune = (items: Json[]): Json[] =>
      items.filter((e) => !(isObject(e) && remove.has(String(e.name)))).map((e) => {
        if (!isObject(e)) return e;
        const copy: JsonObject = { ...e };
        for (const key of ['group', 'lines', 'loops']) if (Array.isArray(copy[key])) copy[key] = prune(copy[key] as Json[]);
        return copy;
      });
    parts = prune(parts);
  }

  if (variant.override !== undefined) {
    if (!isObject(variant.override)) throw new SpecError('override must map part or group names to the fields to replace');
    for (const [name, fields] of Object.entries(variant.override)) {
      if (!isObject(fields)) throw new SpecError(`override: ${JSON.stringify(name)} must map to an object of fields`);
      const hits = [...entries(parts)].filter((e) => e.name === name);
      if (!hits.length) throw new SpecError(`override: no part or group named ${JSON.stringify(name)} in ${baseLabel}`);
      for (const e of hits) {
        // old names ("skin" for a group's "wrap", "wrap" for a part's "shell"): one replaces the other
        const renamed: [string, string][] = 'group' in e ? [['wrap', 'skin'], ['skin', 'wrap']] : [['shell', 'wrap'], ['wrap', 'shell']];
        for (const [next, old] of renamed) if (next in fields) delete e[old];
        for (const [k, v] of Object.entries(fields)) {
          if (v === null) delete e[k];
          else e[k] = clone(v);
        }
      }
    }
  }

  if (variant.add !== undefined) {
    if (!Array.isArray(variant.add)) throw new SpecError('add must be a list of parts');
    parts = [...parts, ...clone(variant.add)];
  }

  // Children for a group: a top-level `add` can't put a part inside a wrap modifier's group.
  if (variant.addTo !== undefined) {
    if (!isObject(variant.addTo)) throw new SpecError('addTo must map group names to lists of parts');
    for (const [name, children] of Object.entries(variant.addTo)) {
      if (!Array.isArray(children)) throw new SpecError(`addTo: ${JSON.stringify(name)} must map to a list of parts`);
      const hits = [...entries(parts)].filter((e) => e.name === name && Array.isArray(e.group));
      if (!hits.length) throw new SpecError(`addTo: no group named ${JSON.stringify(name)} in ${baseLabel}`);
      for (const e of hits) (e.group as Json[]).push(...clone(children));
    }
  }

  if (variant.recolor !== undefined) {
    if (!isObject(variant.recolor)) throw new SpecError('recolor must map colours to colours');
    const recolor = new Map(Object.entries(variant.recolor).map(([k, v]) => [k.toLowerCase(), v]));
    const paint = (obj: Json) => {
      if (Array.isArray(obj)) obj.forEach(paint);
      else if (isObject(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          if (k === 'color' && typeof v === 'string') {
            const to = recolor.get(v.toLowerCase()) ?? recolor.get(v.length === 9 ? `#${v.slice(3).toLowerCase()}` : '');
            if (to !== undefined) obj[k] = to;
          } else paint(v);
        }
      }
    };
    paint(parts);
    if (out.defaults) paint(out.defaults);
  }

  const scale = variant.scale === undefined ? 1 : Number(variant.scale);
  if (!Number.isFinite(scale) || scale <= 0) throw new SpecError('scale must be a number > 0');
  if (scale !== 1) {
    try {
      parts = expandShapes(parts); // shapes are sized in world units: expand them so they scale too
    } catch (error) {
      throw error instanceof ShapeError ? new SpecError(error.message) : error;
    }
    const grow = (items: Json[]) => {
      for (const e of items) {
        if (Array.isArray(e)) {
          // a stitch member given as a bare node list
          e.forEach((n, i) => Array.isArray(n) && (e[i] = scaleNode(n as number[], scale)));
          continue;
        }
        if (!isObject(e)) continue;
        if (Array.isArray(e.nodes)) e.nodes = e.nodes.map((n) => (Array.isArray(n) ? scaleNode(n as number[], scale) : n));
        for (const key of ['group', 'lines', 'loops']) if (Array.isArray(e[key])) grow(e[key] as Json[]);
      }
    };
    grow(parts);
  }

  out.parts = parts;
  for (const [k, v] of Object.entries(variant)) if (!VARIANT_KEYS.includes(k)) out[k] = clone(v);
  return out;
}

function scaleNode(n: number[], scale: number): number[] {
  return [...n.slice(0, 4).map((c) => Number((c * scale).toFixed(5))), ...n.slice(4)];
}

/**
 * Expands `extends` (recursively). `load` reads a base spec by the path the variant gives,
 * relative to the variant's own location (`from`), and returns it with its location.
 * `anchor` rewrites a base's image/import paths so they stay relative to the variant.
 */
export function resolveExtends(
  data: JsonObject,
  load: (path: string, from: string) => { data: JsonObject; location: string },
  from = '',
  anchor?: (path: string, baseLocation: string) => string,
  seen = new Set<string>(),
): JsonObject {
  if (!('extends' in data)) return data;
  const { data: baseData, location } = load(String(data.extends), from);
  if (seen.has(location)) throw new SpecError(`extends cycle at ${location}`);
  seen.add(location);
  const base = clone(resolveExtends(baseData, load, location, anchor, seen));
  if (anchor) {
    const fix = (obj: Json) => {
      if (Array.isArray(obj)) obj.forEach(fix);
      else if (isObject(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          if ((k === 'image' || k === 'import') && typeof v === 'string' && v) obj[k] = anchor(v, location);
          else fix(v);
        }
      }
    };
    fix(base.parts ?? []);
  }
  return applyVariant(base, data, String(data.extends));
}

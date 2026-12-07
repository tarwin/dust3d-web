// Garment shells that follow a body part: {"shell": "torso", ...}. A port of upstream
// Dust3D's tools/agent_modeling/dust3d_agent/garment.py (MIT).
//
// A garment built on the same chain as the body part under it, with slightly larger radii,
// bends at the same nodes by the same bones, so it stays outside the body in every pose.
//
//   shell      the body part to follow (a tube part, by name, anywhere in the model)
//   offset     added to every radius (default 0.012)
//   scale      multiplies every radius first (default 1)
//   range      [from, to]: the stretch of the chain to cover, as fractions of its length
//   flare      extra radius at the `to` end (a skirt, a cuff); flareStart: at the `from` end

import { ShapeError } from './shapes.ts';
import type { Json, JsonObject } from './model.ts';

const SHELL_KEYS = new Set(['shell', 'offset', 'scale', 'range', 'flare', 'flareStart']);
const COPIED = ['mirror', 'cutFace', 'cutRotation', 'deformThickness', 'deformWidth', 'flatten', 'deformUnified', 'subdivided', 'chamfered', 'smooth'];

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const round6 = (v: number) => Number(v.toFixed(6));

function find(elements: Json[], name: string): JsonObject | undefined {
  for (const e of elements) {
    if (!isObject(e)) continue;
    if (e.name === name && 'nodes' in e) return e;
    if (Array.isArray(e.group)) {
      const hit = find(e.group, name);
      if (hit) return hit;
    }
  }
  return undefined;
}

const lerp = (a: number[], b: number[], t: number) => a.map((x, i) => x + (b[i] - x) * t);
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function shellPart(raw: JsonObject, source: JsonObject): JsonObject {
  const name = String(raw.name || `shell_${raw.shell}`);
  const nodes = (Array.isArray(source.nodes) ? source.nodes : []) as number[][];
  if (nodes.length < 2) throw new ShapeError(`shell ${JSON.stringify(name)}: body part ${JSON.stringify(raw.shell)} has a single node; a shell needs a chain`);
  if (source.loop) throw new ShapeError(`shell ${JSON.stringify(name)}: body part ${JSON.stringify(raw.shell)} is a closed loop; a shell needs an open chain`);
  const offset = Number(raw.offset ?? 0.012);
  const scale = Number(raw.scale ?? 1);
  const [lo, hi] = (Array.isArray(raw.range) ? raw.range : [0, 1]).map(Number);
  if (!(lo >= 0 && lo < hi && hi <= 1)) throw new ShapeError(`shell ${JSON.stringify(name)}: range must be [from, to] with 0 <= from < to <= 1`);
  const [flare, flare0] = [Number(raw.flare ?? 0), Number(raw.flareStart ?? 0)];

  // the chain as points along its length, 6-number nodes kept (per-node width/thickness)
  const pts = nodes.map((n) => [...n.map(Number), ...(n.length === 4 ? [1, 1] : [])]);
  const seg = pts.slice(1).map((b, i) => dist(pts[i], b));
  const total = seg.reduce((a, b) => a + b, 0) || 1;
  const cum = [0];
  for (const s of seg) cum.push(cum[cum.length - 1] + s / total);

  const at = (f: number): [number[], number] => {
    for (let i = 0; i < seg.length; i++) {
      if (cum[i + 1] >= f - 1e-9) {
        const t = cum[i + 1] - cum[i] < 1e-12 ? 0 : (f - cum[i]) / (cum[i + 1] - cum[i]);
        return [lerp(pts[i], pts[i + 1], Math.min(Math.max(t, 0), 1)), i];
      }
    }
    return [pts[pts.length - 1], seg.length - 1];
  };

  const chain: [number, number[]][] = [[lo, at(lo)[0]]];
  for (let i = 1; i < pts.length - 1; i++) if (lo + 1e-4 < cum[i] && cum[i] < hi - 1e-4) chain.push([cum[i], pts[i]]);
  chain.push([hi, at(hi)[0]]);

  let sourceBones = source.bones ?? [];
  if (typeof sourceBones === 'string') sourceBones = new Array(seg.length).fill(sourceBones);
  const srcBones = (Array.isArray(sourceBones) ? sourceBones : []).map((b) => (b ? String(b) : ''));
  const bones: string[] = [];
  for (let k = 0; k + 1 < chain.length; k++) {
    const [, i] = at((chain[k][0] + chain[k + 1][0]) / 2);
    bones.push(i < srcBones.length ? srcBones[i] : '');
  }

  const outNodes = chain.map(([f, p]) => {
    const u = (f - lo) / (hi - lo);
    const r = p[3] * scale + offset + flare0 * (1 - u) + flare * u;
    if (Math.abs(p[4] - 1) > 1e-9 || Math.abs(p[5] - 1) > 1e-9) {
      // a deformed ring grows by the same offset on both axes
      return [p[0], p[1], p[2], r, (p[3] * scale * p[4] + offset) / r, (p[3] * scale * p[5] + offset) / r].map(round6);
    }
    return [p[0], p[1], p[2], r].map(round6);
  });

  const part: JsonObject = { name, nodes: outNodes, combine: 'Uncombined', rounded: false };
  if (bones.some(Boolean)) part.bones = bones;
  for (const k of COPIED) if (k in source) part[k] = source[k];
  for (const [k, v] of Object.entries(raw)) if (!SHELL_KEYS.has(k)) part[k] = v;
  return part;
}

/** The entry as a shell (its old part-level "wrap" key renamed), or undefined. A group's "wrap" is the wrap modifier. */
function asShell(e: Json): JsonObject | undefined {
  if (!isObject(e) || 'group' in e) return undefined;
  if ('shell' in e) {
    if ('wrap' in e) throw new ShapeError(`shell ${JSON.stringify(e.name)}: has both "shell" and "wrap" (its old name); keep only "shell"`);
    return e;
  }
  if (typeof e.wrap === 'string') {
    const { wrap, ...rest } = e;
    return { ...rest, shell: wrap };
  }
  return undefined;
}

/** Replaces every {"shell": ...} entry (also inside groups) with a tube part that follows its body part. */
export function expandShells(elements: Json[], _defaults: JsonObject = {}, root: Json[] = elements): Json[] {
  return elements.map((e) => {
    const shell = asShell(e);
    if (shell) {
      const source = find(root, String(shell.shell));
      if (!source) throw new ShapeError(`shell ${JSON.stringify(shell.name)}: no tube part named ${JSON.stringify(shell.shell)} to follow`);
      return shellPart(shell, source);
    }
    if (isObject(e) && Array.isArray(e.group)) return { ...e, group: expandShells(e.group, _defaults, root) };
    return e;
  });
}

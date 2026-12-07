// Hard-surface shapes: boxes, beams, cylinders, plates, bolts and grooves, expanded into
// ordinary tube parts before anything else sees them. A port of upstream Dust3D's
// tools/agent_modeling/dust3d_agent/shapes.py (MIT).
//
// A sweep with a custom polygon cut face, flat ends, no subdivision, no extra rings and a
// low smoothing angle is a crisp prism. These shapes work out the chain's cross-section
// frame, normalise the profile as Dust3D does and re-centre it.

import type { Json, JsonObject } from './model.ts';
import { tubeAxes } from './model.ts';

export class ShapeError extends Error {}

export const SHAPES = ['box', 'beam', 'prism', 'cylinder', 'plate', 'bolts', 'groove'];
const COMMON = new Set(['name', 'color', 'bones', 'combine', 'metallic', 'roughness', 'emissive', 'slot', 'smooth', 'mirror', 'disabled', 'image', 'interpolate', 'subdivided', 'rounded', 'hard']);
const HARD_DEFAULTS: JsonObject = { rounded: false, subdivided: false, chamfered: false, interpolate: false, smooth: 30, hard: true };

type V = number[];
const add = (a: V, b: V) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V, b: V) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V, s: number) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.sqrt(dot(a, a));
const round = (v: number, digits: number) => Number(v.toFixed(digits));

function unitOf(a: V): V {
  const n = len(a);
  if (n < 1e-12) throw new ShapeError('zero-length direction');
  return mul(a, 1 / n);
}

function vec(x: Json | undefined, what = 'vector'): V {
  if (!Array.isArray(x) || x.length !== 3 || x.some((c) => !Number.isFinite(Number(c)))) throw new ShapeError(`${what} must be [x, y, z], got ${JSON.stringify(x)}`);
  return x.map(Number);
}

const numberOr = (v: Json | undefined, fallback: number) => (v === undefined || v === null ? fallback : Number(v));

/** (side, up) perpendicular to axis, with up as close to upHint as possible. */
function frame(axis: V, upHint?: Json): [V, V] {
  axis = unitOf(axis);
  let up = Array.isArray(upHint) ? upHint.map(Number) : [0, 1, 0];
  if (Math.abs(dot(unitOf(up), axis)) > 0.98) up = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const side = unitOf(cross(up, axis));
  return [side, unitOf(cross(axis, side))];
}

function bevelRect(w: number, h: number, b: number): number[][] {
  const [hw, hh] = [w / 2, h / 2];
  b = Math.max(0, Math.min(b, hw * 0.45, hh * 0.45));
  if (b <= 1e-9) return [[hw, hh], [-hw, hh], [-hw, -hh], [hw, -hh]];
  return [[hw - b, hh], [-hw + b, hh], [-hw, hh - b], [-hw, -hh + b], [-hw + b, -hh], [hw - b, -hh], [hw, -hh + b], [hw, hh - b]];
}

/** A closed polygon [[side, up], ...] in world units, counter-clockwise. */
export function profilePoints(
  kind: string,
  w: number,
  h: number,
  opts: { t?: number; web?: number; top?: number; sides?: number; b?: number; points?: Json } = {},
): number[][] {
  const t = opts.t ?? Math.min(w, h) * 0.2;
  const web = opts.web ?? t;
  if (kind === 'rect') return bevelRect(w, h, opts.b ?? 0);
  const [hw, hh] = [w / 2, h / 2];
  // I and T flanges taper towards their tips, as rolled sections do (and a flat cap
  // needs the underside points off one line to triangulate)
  const tip = t * 0.75;
  switch (kind) {
    case 'I':
      return [[hw, hh], [-hw, hh], [-hw, hh - tip], [-web / 2, hh - t], [-web / 2, -hh + t], [-hw, -hh + tip], [-hw, -hh], [hw, -hh], [hw, -hh + tip], [web / 2, -hh + t], [web / 2, hh - t], [hw, hh - tip]];
    case 'L':
      return [[-hw, hh], [-hw, -hh], [hw, -hh], [hw, -hh + t], [-hw + t, -hh + t], [-hw + t, hh]];
    case 'T':
      return [[hw, hh], [-hw, hh], [-hw, hh - tip], [-web / 2, hh - t], [-web / 2, -hh], [web / 2, -hh], [web / 2, hh - t], [hw, hh - tip]];
    case 'U':
      return [[-hw, hh], [-hw, -hh], [hw, -hh], [hw, hh], [hw - t, hh], [hw - t, -hh + t], [-hw + t, -hh + t], [-hw + t, hh]];
    case 'trapezoid': {
      const tp = (opts.top ?? w * 0.5) / 2;
      return [[hw, -hh], [tp, hh], [-tp, hh], [-hw, -hh]];
    }
    case 'ngon': {
      const n = Math.max(3, Math.trunc(opts.sides ?? 8));
      const r = w / 2;
      // a flat side at the top, so hexagon bolts and octagon posts sit square
      const off = Math.PI / 2 - Math.PI / n;
      return Array.from({ length: n }, (_, i) => [r * Math.cos(off + (2 * Math.PI * i) / n), ((r * Math.sin(off + (2 * Math.PI * i) / n)) * h) / w]);
    }
    case 'polygon': {
      const pts = opts.points;
      if (!Array.isArray(pts) || pts.length < 3) throw new ShapeError('profile polygon needs >= 3 points');
      return pts.map((p) => (Array.isArray(p) ? [Number(p[0]), Number(p[1])] : [NaN, NaN]));
    }
  }
  throw new ShapeError(`unknown profile ${JSON.stringify(kind)} (rect, I, L, T, U, trapezoid, ngon, polygon)`);
}

/** Nodes and a normalised cut face for a path, a per-node profile scale and a profile in the (side, up) frame. */
function sweep(path: V[], radiusScale: number[], profile: number[][], side: V, up: V, whScale?: number[][]): [number[][], number[][]] {
  const us = profile.map((p) => p[0]);
  const vs = profile.map((p) => p[1]);
  const cs = (Math.max(...us) + Math.min(...us)) / 2;
  const cu = (Math.max(...vs) + Math.min(...vs)) / 2;
  const half = Math.max(Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs)) / 2;
  if (!(half > 1e-9)) throw new ShapeError('profile has no size');
  // Dust3D re-centres the profile on its bounding box, so move the chain instead
  const shift = add(mul(side, cs), mul(up, cu));
  const nodes = path.map((p, i) => [...add(p, shift), half * radiusScale[i]]);
  const axes = tubeAxes(nodes);
  if (!axes) throw new ShapeError('a shape needs at least two distinct points');
  const [tu, tv] = axes;
  if (whScale) {
    // Dust3D scales along the tube's u (width) and v (thickness): hand each to whichever the profile's side lies along
    const sideOnU = Math.abs(dot(side, tu)) >= Math.abs(dot(side, tv));
    nodes.forEach((n, i) => n.push(...(sideOnU ? whScale[i] : [whScale[i][1], whScale[i][0]])));
  }
  const face = profile.map(([s, u]) => {
    const w = add(mul(side, s - cs), mul(up, u - cu));
    return [round(dot(w, tu) / half, 5), round(dot(w, tv) / half, 5)];
  });
  return [nodes, face];
}

const mirrorVec = (v: V) => [-v[0], v[1], v[2]];
const swapSide = (b: string) => b.replace(/Left/g, '\0').replace(/Right/g, 'Left').replace(/\0/g, 'Right');

function part(raw: JsonObject, nodes: number[][], face: number[][], extra?: JsonObject): JsonObject {
  const out: JsonObject = { ...HARD_DEFAULTS };
  for (const k of COMMON) if (k in raw && k !== 'mirror') out[k] = raw[k];
  out.nodes = nodes.map((n) => n.map((c) => round(c, 6)));
  out.cutFace = face;
  if (extra) Object.assign(out, extra);
  return out;
}

function emit(raw: JsonObject, path: V[], scale: number[], profile: number[][], side: V, up: V, extra?: JsonObject, whScale?: number[][]): JsonObject[] {
  const [nodes, face] = sweep(path, scale, profile, side, up, whScale);
  const parts = [part(raw, nodes, face, extra)];
  if (raw.mirror) {
    // mirroring flips handedness: flip the side axis so the profile mirrors too
    const [mnodes, mface] = sweep(path.map(mirrorVec), scale, profile.map((p) => [-p[0], p[1]]), mirrorVec(side), mirrorVec(up), whScale);
    const m = part(raw, mnodes, mface, extra);
    if (raw.name) m.name = `${raw.name}_mirror`;
    if (typeof raw.bones === 'string') m.bones = swapSide(raw.bones);
    else if (Array.isArray(raw.bones)) m.bones = raw.bones.map((b) => (b ? swapSide(String(b)) : b));
    parts.push(m);
  }
  return parts;
}

function checkKeys(raw: JsonObject, allowed: string[]) {
  const ok = new Set([...allowed, ...COMMON, 'shape']);
  const unknown = Object.keys(raw).filter((k) => !ok.has(k));
  if (unknown.length) throw new ShapeError(`shape ${JSON.stringify(raw.name)} (${raw.shape}): unknown keys ${JSON.stringify(unknown.sort())}`);
}

const pick = (size: V, direction: V) => size.reduce((s, v, i) => s + Math.abs(direction[i]) * v, 0);

function box(raw: JsonObject): JsonObject[] {
  checkKeys(raw, ['center', 'size', 'axis', 'up', 'bevel', 'taper', 'profile', 'top', 'thickness', 'web']);
  const c = vec(raw.center ?? [0, 0, 0], 'center');
  const size = vec(raw.size, 'size');
  if (Math.min(...size) <= 0) throw new ShapeError(`box ${JSON.stringify(raw.name)}: sizes must be > 0`);
  let axis = raw.axis;
  if (axis === undefined || axis === null) axis = 'xyz'[size.indexOf(Math.max(...size))];
  let ax: V, side: V, up: V, w: number, h: number, length: number;
  if (typeof axis === 'string') {
    const i = 'xyz'.indexOf(axis);
    if (i < 0) throw new ShapeError(`box ${JSON.stringify(raw.name)}: axis is "x", "y", "z" or a vector`);
    ax = [0, 0, 0];
    ax[i] = 1;
    [side, up] = frame(ax, raw.up ?? (i !== 1 ? [0, 1, 0] : [0, 0, 1]));
    length = size[i];
    [w, h] = [pick(size, side), pick(size, up)];
  } else {
    ax = unitOf(vec(axis, 'axis'));
    [side, up] = frame(ax, raw.up ?? [0, 1, 0]);
    [w, h, length] = size; // [width, height, length] for a free axis
  }
  const half = mul(ax, length / 2);
  const path = [sub(c, half), add(c, half)];
  const prof = profilePoints(String(raw.profile ?? 'rect'), w, h, {
    t: raw.thickness == null ? undefined : Number(raw.thickness),
    web: raw.web == null ? undefined : Number(raw.web),
    top: raw.top == null ? undefined : Number(raw.top),
    b: numberOr(raw.bevel, 0),
  });
  const taper = raw.taper ?? 1;
  if (Array.isArray(taper)) {
    // [width, height] at the far end: a wedge or a hull that narrows one way only
    if (taper.length !== 2 || Math.min(...taper.map(Number)) <= 0) throw new ShapeError(`box ${JSON.stringify(raw.name)}: taper is a number or [width, height] > 0`);
    return emit(raw, path, [1, 1], prof, side, up, undefined, [[1, 1], [Number(taper[0]), Number(taper[1])]]);
  }
  return emit(raw, path, [1, Number(taper)], prof, side, up);
}

function beam(raw: JsonObject, kind?: string): JsonObject[] {
  checkKeys(raw, ['path', 'profile', 'width', 'height', 'thickness', 'web', 'top', 'up', 'bevel', 'taper', 'points', 'sides']);
  const path = (Array.isArray(raw.path) ? raw.path : []).map((p) => vec(p, 'path point'));
  if (path.length < 2) throw new ShapeError(`beam ${JSON.stringify(raw.name)} needs a path of >= 2 points`);
  const w = numberOr(raw.width, 0.1);
  const h = numberOr(raw.height, w);
  const [side, up] = frame(sub(path[1], path[0]), raw.up);
  const prof = profilePoints(kind ?? String(raw.profile ?? 'rect'), w, h, {
    t: raw.thickness == null ? undefined : Number(raw.thickness),
    web: raw.web == null ? undefined : Number(raw.web),
    top: raw.top == null ? undefined : Number(raw.top),
    sides: numberOr(raw.sides, 8),
    b: numberOr(raw.bevel, 0),
    points: raw.points,
  });
  const taper = raw.taper ?? 1;
  let scale: number[];
  if (typeof taper === 'number') {
    const n = path.length;
    scale = path.map((_, i) => 1 + ((taper - 1) * i) / (n - 1));
  } else if (Array.isArray(taper)) {
    scale = taper.map(Number);
    if (scale.length !== path.length) throw new ShapeError(`beam ${JSON.stringify(raw.name)}: taper list needs one value per path point`);
  } else throw new ShapeError(`beam ${JSON.stringify(raw.name)}: taper is a number or one value per path point`);
  return emit(raw, path, scale, prof, side, up);
}

function cylinder(raw: JsonObject): JsonObject[] {
  checkKeys(raw, ['from', 'to', 'radius', 'radius_to', 'sides', 'up', 'bevel']);
  const [a, b] = [vec(raw.from, 'from'), vec(raw.to, 'to')];
  const r = numberOr(raw.radius, 0.05);
  const r2 = numberOr(raw.radius_to, r);
  const [side, up] = frame(sub(b, a), raw.up);
  const prof = profilePoints('ngon', 2 * r, 2 * r, { sides: numberOr(raw.sides, 8) });
  return emit(raw, [a, b], [1, r2 / r], prof, side, up);
}

function plate(raw: JsonObject): JsonObject[] {
  checkKeys(raw, ['center', 'normal', 'size', 'thickness', 'up', 'bevel', 'lift']);
  let c = vec(raw.center, 'center');
  const n = unitOf(vec(raw.normal ?? [0, 1, 0], 'normal'));
  const wh = raw.size;
  if (!Array.isArray(wh) || wh.length !== 2) throw new ShapeError(`plate ${JSON.stringify(raw.name)}: size is [width, height] on the surface`);
  const t = numberOr(raw.thickness, 0.02);
  const lift = numberOr(raw.lift, t * 0.5); // just proud of the surface: no coplanar faces
  c = add(c, mul(n, lift));
  const upv = raw.up ?? (Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1]);
  const [across, along] = frame(n, upv); // two directions lying in the surface
  const [w, h] = [Number(wh[0]), Number(wh[1])];
  const [axis, length, width] = h >= w ? [along, h, w] : [across, w, h];
  const other = axis === along ? across : along;
  const half = mul(axis, length / 2);
  const prof = bevelRect(width, t, numberOr(raw.bevel, 0));
  return emit(raw, [sub(c, half), add(c, half)], [1, 1], prof, other, n, 'combine' in raw ? undefined : { combine: 'Uncombined' });
}

function bolts(raw: JsonObject): JsonObject[] {
  checkKeys(raw, ['points', 'normal', 'radius', 'height', 'sides']);
  const n = unitOf(vec(raw.normal ?? [0, 1, 0], 'normal'));
  const r = numberOr(raw.radius, 0.015);
  const h = numberOr(raw.height, r * 0.8);
  const base = String(raw.name || 'bolt');
  const out: JsonObject[] = [];
  (Array.isArray(raw.points) ? raw.points : []).forEach((point, i) => {
    const p = vec(point, 'bolt point');
    const one: JsonObject = { ...raw, name: `${base}${i}` };
    if (!('combine' in one)) one.combine = 'Uncombined';
    const [side, up] = frame(n);
    const prof = profilePoints('ngon', 2 * r, 2 * r, { sides: numberOr(raw.sides, 6) });
    const a = sub(p, mul(n, h * 0.3)); // sunk a little into the surface
    out.push(...emit(one, [a, add(p, mul(n, h))], [1, 0.8], prof, side, up));
  });
  return out;
}

function groove(raw: JsonObject): JsonObject[] {
  checkKeys(raw, ['from', 'to', 'normal', 'width', 'depth']);
  const [a, b] = [vec(raw.from, 'from'), vec(raw.to, 'to')];
  const n = unitOf(vec(raw.normal ?? [0, 1, 0], 'normal'));
  const w = numberOr(raw.width, 0.01);
  const d = numberOr(raw.depth, w);
  const [side, up] = frame(sub(b, a), n);
  // cut from `depth` below the surface to `depth` above it, so the cutter never lies flush
  const prof = bevelRect(w, 2 * d, 0);
  const one: JsonObject = { ...raw };
  if (!('combine' in one)) one.combine = 'Inversion';
  return emit(one, [a, b], [1, 1], prof, side, up);
}

export function expandShape(raw: JsonObject): JsonObject[] {
  switch (raw.shape) {
    case 'box': return box(raw);
    case 'beam': return beam(raw);
    case 'prism': return beam(raw, 'polygon');
    case 'cylinder': return cylinder(raw);
    case 'plate': return plate(raw);
    case 'bolts': return bolts(raw);
    case 'groove': return groove(raw);
  }
  throw new ShapeError(`unknown shape ${JSON.stringify(raw.shape)} (${SHAPES.join(', ')})`);
}

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Does this list hold a cutter (a groove, or anything combined as an Inversion)? */
function carves(elements: Json[]): boolean {
  return elements.some((e) => isObject(e) && (e.shape === 'groove' || e.combine === 'Inversion'));
}

/**
 * Expands every {"shape": ...} entry (also inside groups) into plain tube parts. Shapes
 * are kitbashed by default (each its own closed shell, Uncombined); where a list also holds
 * a cutter they are unioned instead, so the cutter has a surface to carve.
 */
export function expandShapes(elements: Json[]): Json[] {
  const fallback = carves(elements) ? 'Normal' : 'Uncombined';
  const out: Json[] = [];
  for (const e of elements) {
    if (isObject(e) && 'shape' in e) {
      const e2: JsonObject = { ...e };
      if (!('combine' in e2) && e2.shape !== 'groove') e2.combine = fallback;
      out.push(...expandShape(e2));
    } else if (isObject(e) && Array.isArray(e.group)) {
      out.push({ ...e, group: expandShapes(e.group) });
    } else out.push(e);
  }
  return out;
}

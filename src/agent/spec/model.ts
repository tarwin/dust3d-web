// The model spec: a JSON description of a Dust3D model that an AI agent writes, and
// that compile.ts turns into a document. A port of the spec of upstream Dust3D's agent
// modeling toolkit (tools/agent_modeling/dust3d_agent/spec.py, MIT), extended so a
// decompiled document survives a round trip (`attrs`, `componentAttrs`, roles).
//
// World frame: +Y up, +Z forward (a creature faces +Z), +X is the creature's LEFT.
// That is also the generated mesh's space: x = canvas x - originX, y = originY - y,
// z = originZ - z.
//
// Erasable TypeScript only, no imports from the app: Node tests and the MCP bridge use it.

import { expandShells } from './garment.ts';
import { ShapeError, expandShapes } from './shapes.ts';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** A [x, y, z, radius] node, or [x, y, z, radius, width, thickness] with its own cross-section scale. */
export type SpecNode = number[];

/** Preset name, polygon [[u, v], ...], {stroke: [[u, v, r], ...]}, or {part: name} (a part with role CutFace). */
export type CutFace = string | number[][] | { stroke: number[][] } | { part: string };

export interface Part {
  kind: 'part';
  name: string;
  nodes: number[][]; // [x, y, z, r]
  /** per node [width, thickness] scale; [] when no node has them */
  nodeDeform: number[][];
  bones: string[]; // per edge, '' = none
  mirror: boolean;
  /** '#aarrggbb' (Dust3D's form); '' for a stitch member taking its group's; 'none' to write none (a JSON null) */
  color: string;
  cutFace: CutFace;
  rounded: boolean;
  subdivided: boolean;
  chamfered: boolean;
  deformThickness: number;
  deformWidth: number;
  cutRotation: number;
  metallic: number;
  roughness: number;
  emissive: number;
  slot: string;
  combine: string;
  loop: boolean;
  /** smooth-normal cutoff in degrees; undefined writes none (the core's 0) */
  smooth: number | undefined;
  flatten: Record<string, number>;
  deformUnified: boolean;
  interpolate: boolean;
  hard: boolean;
  disabled: boolean;
  /** a colour image: a file path or asset reference the compiler resolves */
  image: string;
  /** Model, ImportedModel, Paint, Hair; StitchingLine / StitchingLoop for stitch members */
  target: string;
  /** ImportedModel: the .glb swept along the chain (a file path or asset reference) */
  importPath: string;
  fillInterior: boolean;
  /** document attributes of the part the spec has no key for (kept as they are) */
  attrs: Record<string, string>;
  /** the same, for the part's component */
  componentAttrs: Record<string, string>;
}

export interface Group {
  kind: 'group';
  name: string;
  children: Element[];
  /** '' (plain group), 'lines' or 'loops' */
  stitch: '' | 'lines' | 'loops';
  combine: string;
  color: string;
  smooth: number | undefined;
  image: string;
  slot: string;
  frontClosed: boolean;
  backClosed: boolean;
  sideClosed: boolean;
  targetSegments: number;
  backCloseDepthRatio: number | undefined;
  backCloseSharpness: number | undefined;
  /** stitch lines only: an X-mirrored copy of the whole group */
  mirror: boolean;
  wrap: Record<string, Json>;
  attrs: Record<string, string>;
}

export type Element = Part | Group;

export interface Animation {
  type: string;
  name: string;
  params: Record<string, string>;
}

export interface ModelSpec {
  name: string;
  elements: Element[];
  rig: string;
  animations: Animation[];
  headHasEyelids: boolean;
  autoOrder: boolean;
  /** canvas attributes the spec has no key for */
  canvasAttrs: Record<string, string>;
  /** keys that were read but have no effect here (upstream toolkit features dust3d-web lacks) */
  ignored: string[];
}

export class SpecError extends Error {}

export const CUT_FACES = ['Quad', 'Pentagon', 'Hexagon', 'Triangle'];
export const COMBINE_MODES = ['Normal', 'Inversion', 'Uncombined'];
export const RIGS = ['Biped', 'Quadruped', 'Bird', 'Fish', 'Insect', 'Snake', 'Spider'];
const ROLES = ['Model', 'Paint', 'Hair', 'CutFace'];

export const PART_KEYS = new Set([
  'name', 'nodes', 'bones', 'mirror', 'color', 'cutFace', 'rounded', 'subdivided', 'chamfered', 'deformThickness',
  'deformWidth', 'cutRotation', 'metallic', 'roughness', 'emissive', 'slot', 'combine', 'loop', 'smooth', 'flatten',
  'deformUnified', 'interpolate', 'hard', 'disabled', 'image', 'import', 'role', 'attrs', 'componentAttrs',
]);
// "skin" is the old name of "wrap", still read so existing specs keep working.
export const GROUP_KEYS = new Set(['name', 'group', 'combine', 'color', 'smooth', 'image', 'slot', 'wrap', 'skin', 'attrs']);
const STITCH_MATERIAL_KEYS = ['metallic', 'roughness', 'emissive'];
const LINES_KEYS = new Set(['name', 'stitch', 'lines', 'combine', 'color', 'smooth', 'image', 'frontClosed', 'backClosed', 'sideClosed', 'targetSegments', 'mirror', 'attrs', ...STITCH_MATERIAL_KEYS]);
const LOOPS_KEYS = new Set(['name', 'stitch', 'loops', 'combine', 'color', 'smooth', 'image', 'backClosed', 'backCloseDepthRatio', 'backCloseSharpness', 'targetSegments', 'attrs', ...STITCH_MATERIAL_KEYS]);
const MEMBER_KEYS = new Set(['name', 'nodes', 'bones', 'color', 'closed', 'fillInterior', 'disabled', 'attrs', 'componentAttrs']);
// Upstream toolkit keys for its game kit (outfit meshes, weight smoothing, posed clips):
// read so its specs load, but they change nothing here.
const IGNORED_TOP_KEYS = ['smoothWeights', 'budget'];

/** The wrap modifier of a group: one surface wrapped around everything its children generate. */
export const WRAP_MODES: Record<string, string> = { creature: 'Skin', cloth: 'Cloth' };
export const WRAP_KEYS = new Set([
  'mode', 'offset', 'smoothness', 'drape', 'drapeLength', 'openTop', 'openBottom', 'thickness', 'faces', 'keep',
  'weightRadius', 'bindTo', 'pattern', 'patternColor', 'patternScale', 'belly', 'wrinkles', 'wrinkleSize',
]);
export const WRAP_ATTRS: Record<string, string> = {
  offset: 'wrapOffset', smoothness: 'wrapSmoothness', drape: 'wrapDrape', drapeLength: 'wrapDrapeLength',
  openTop: 'wrapOpenTop', openBottom: 'wrapOpenBottom', thickness: 'wrapThickness', faces: 'wrapFaces',
  weightRadius: 'wrapWeightRadius', patternScale: 'wrapPatternScale', belly: 'wrapBelly',
  wrinkles: 'wrapWrinkles', wrinkleSize: 'wrapWrinkleSize',
};
export const WRAP_PATTERNS: Record<string, string> = { spots: 'Spots', rosettes: 'Rosettes', stripes: 'Stripes', patches: 'Patches', mottled: 'Mottled' };

const COLOR_RE = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const repr = (v: unknown) => JSON.stringify(v);

function bool(v: unknown, fallback: boolean): boolean {
  return v === undefined || v === null ? fallback : !!v;
}

function num(owner: string, key: string, v: unknown, fallback: number): number;
function num(owner: string, key: string, v: unknown, fallback: number | undefined): number | undefined;
function num(owner: string, key: string, v: unknown, fallback: number | undefined): number | undefined {
  if (v === undefined || v === null) return fallback;
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new SpecError(`${owner}: ${key} must be a number, got ${repr(v)}`);
  return n;
}

/** '#rrggbb' or '#aarrggbb' as Dust3D stores it ('#aarrggbb', lower case). */
export function normColor(c: unknown): string {
  if (typeof c !== 'string' || !COLOR_RE.test(c)) throw new SpecError(`bad color ${repr(c)} (use #RRGGBB)`);
  c = c.toLowerCase();
  return (c as string).length === 9 ? (c as string) : `#ff${(c as string).slice(1)}`;
}

function stringAttrs(owner: string, key: string, raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (!isObject(raw)) throw new SpecError(`${owner}: ${key} must be an object of document attributes`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = typeof v === 'string' ? v : typeof v === 'boolean' ? String(v) : String(v);
  return out;
}

function parseCutFace(pname: string, cut: unknown): CutFace {
  if (typeof cut === 'string') {
    if (CUT_FACES.includes(cut)) return cut;
    throw new SpecError(`part ${repr(pname)}: cutFace must be one of ${CUT_FACES.join(', ')}, a polygon, a stroke or {"part": name}`);
  }
  if (Array.isArray(cut)) {
    const pts = cut.map((p) => (Array.isArray(p) ? p.map(Number) : []));
    if (pts.length < 3 || pts.some((p) => p.length !== 2 || p.some((v) => !Number.isFinite(v))))
      throw new SpecError(`part ${repr(pname)}: polygon cutFace needs >= 3 [u, v] points`);
    return pts;
  }
  if (isObject(cut) && typeof cut.part === 'string' && cut.part) return { part: cut.part };
  if (isObject(cut) && Array.isArray(cut.stroke)) {
    const pts = cut.stroke.map((p) => (Array.isArray(p) ? p.map(Number) : []));
    if (pts.length < 2 || pts.some((p) => p.length !== 3 || !(p[2] > 0)))
      throw new SpecError(`part ${repr(pname)}: stroke cutFace needs >= 2 [u, v, radius>0] points`);
    return { stroke: pts };
  }
  throw new SpecError(`part ${repr(pname)}: bad cutFace ${repr(cut)}`);
}

function parseFlatten(pname: string, raw: unknown): Record<string, number> {
  if (!raw) return {};
  if (!isObject(raw) || Object.keys(raw).some((k) => !['x', 'y', 'z'].includes(k)))
    throw new SpecError(`part ${repr(pname)}: flatten must look like {"x": 0.2} (axes x/y/z)`);
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, num(pname, `flatten.${k}`, v, 1)]));
}

function cleanNodes(pname: string, nodes: unknown, minCount = 1): number[][] {
  if (!Array.isArray(nodes) || nodes.length < minCount) throw new SpecError(`part ${repr(pname)} needs at least ${minCount} node(s)`);
  return nodes.map((n) => {
    if (!Array.isArray(n) || (n.length !== 4 && n.length !== 6))
      throw new SpecError(`part ${repr(pname)}: node must be [x, y, z, radius] or [x, y, z, radius, width, thickness], got ${repr(n)}`);
    const v = n.map(Number);
    if (v.some((c) => !Number.isFinite(c))) throw new SpecError(`part ${repr(pname)}: non-finite node ${repr(n)}`);
    if (!(v[3] > 0)) throw new SpecError(`part ${repr(pname)}: radius must be > 0, got ${repr(n[3])}`);
    if (v.length === 6 && (v[4] <= 0 || v[5] <= 0)) throw new SpecError(`part ${repr(pname)}: node width/thickness scale must be > 0, got ${repr(n)}`);
    return v.slice(0, 4);
  });
}

function nodeDeform(nodes: unknown): number[][] {
  if (!Array.isArray(nodes) || !nodes.some((n) => Array.isArray(n) && n.length === 6)) return [];
  return nodes.map((n) => (Array.isArray(n) && n.length === 6 ? [Number(n[4]), Number(n[5])] : [1, 1]));
}

function cleanBones(pname: string, bones: unknown, edgeCount: number): string[] {
  if (bones === undefined || bones === null || bones === '') return [];
  const list = typeof bones === 'string' ? new Array(edgeCount).fill(bones) : bones;
  if (!Array.isArray(list)) throw new SpecError(`part ${repr(pname)}: bones must be a bone name or one name per edge`);
  const out = list.map((b) => (b ? String(b) : ''));
  if (out.length && out.length !== edgeCount) throw new SpecError(`part ${repr(pname)}: ${out.length} bones given for ${edgeCount} edges`);
  return out;
}

const SLOT_RE = /^[a-z][a-z0-9]*\/[A-Za-z0-9_-]+$/;
function checkSlot(pname: string, slot: unknown): string {
  const s = String(slot ?? '');
  if (s && !SLOT_RE.test(s)) throw new SpecError(`${repr(pname)}: slot must look like "armor/2" (slot name in lower case letters/digits, then a variant), got ${repr(s)}`);
  return s;
}

function checkCombine(pname: string, combine: unknown): string {
  const c = String(combine ?? 'Normal');
  if (!COMBINE_MODES.includes(c)) throw new SpecError(`${repr(pname)}: combine must be one of ${COMBINE_MODES.join(', ')}`);
  return c;
}

function inheritSlot(children: Element[], slot: string) {
  for (const c of children) {
    if (c.slot) continue;
    c.slot = slot;
    if (c.kind === 'group') inheritSlot(c.children, slot);
  }
}

function checkWrap(gname: string, wrap: unknown): Record<string, Json> {
  if (wrap === undefined || wrap === null || wrap === false || (isObject(wrap) && !Object.keys(wrap).length)) return {};
  if (typeof wrap === 'string') wrap = { mode: wrap };
  if (!isObject(wrap)) throw new SpecError(`group ${repr(gname)}: wrap must be "creature", "cloth" or an object`);
  const unknown = Object.keys(wrap).filter((k) => !WRAP_KEYS.has(k));
  if (unknown.length) throw new SpecError(`group ${repr(gname)}: unknown wrap keys ${repr(unknown.sort())} (known: ${[...WRAP_KEYS].sort().join(', ')})`);
  const mode = String(wrap.mode ?? 'creature');
  if (!(mode in WRAP_MODES)) throw new SpecError(`group ${repr(gname)}: wrap mode must be one of ${Object.keys(WRAP_MODES).join(', ')}, got ${repr(mode)}`);
  const out: Record<string, Json> = { mode };
  if ('bindTo' in wrap) {
    if (typeof wrap.bindTo !== 'string' || !wrap.bindTo) throw new SpecError(`group ${repr(gname)}: wrap bindTo must be the name of a group`);
    out.bindTo = wrap.bindTo;
  }
  if ('keep' in wrap) {
    if (typeof wrap.keep !== 'boolean') throw new SpecError(`group ${repr(gname)}: wrap keep must be true or false`);
    out.keep = wrap.keep;
  }
  if ('pattern' in wrap) {
    if (typeof wrap.pattern !== 'string' || !(wrap.pattern in WRAP_PATTERNS))
      throw new SpecError(`group ${repr(gname)}: wrap pattern must be one of ${Object.keys(WRAP_PATTERNS).join(', ')}, got ${repr(wrap.pattern)}`);
    out.pattern = wrap.pattern;
  }
  if ('patternColor' in wrap) {
    try {
      out.patternColor = normColor(wrap.patternColor);
    } catch {
      throw new SpecError(`group ${repr(gname)}: wrap patternColor must be a colour (#RRGGBB), got ${repr(wrap.patternColor)}`);
    }
  }
  const ranges: Record<string, [number, number, string]> = {
    drape: [0, 1, ''],
    openTop: [0, 0.45, ' (fraction of the height)'],
    openBottom: [0, 0.45, ' (fraction of the height)'],
    faces: [64, 40000, ''],
    wrinkles: [0, 1, ''],
    wrinkleSize: [0.2, 4, ' (1: a natural fold width for the figure)'],
    belly: [0, 1, ''],
    patternScale: [0.005, 1, ' (world units)'],
  };
  for (const k of Object.keys(WRAP_ATTRS)) {
    if (!(k in wrap)) continue;
    const v = wrap[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new SpecError(`group ${repr(gname)}: wrap ${k} must be a number, got ${repr(v)}`);
    const range = ranges[k];
    if (range && !(v >= range[0] && v <= range[1])) throw new SpecError(`group ${repr(gname)}: wrap ${k} must be within [${range[0]}, ${range[1]}]${range[2]}, got ${v}`);
    if (['smoothness', 'thickness', 'drapeLength', 'weightRadius'].includes(k) && v < 0) throw new SpecError(`group ${repr(gname)}: wrap ${k} must not be negative, got ${v}`);
    out[k] = v;
  }
  return out;
}

export interface ParseOptions {
  /** where `image` / `import` paths may point: returns false for a path that cannot be found */
  hasFile?: (path: string) => boolean;
}

/** A spec (JSON, with any `extends` already resolved) as a ModelSpec. Throws SpecError. */
export function parseSpec(data: unknown, options: ParseOptions = {}): ModelSpec {
  if (!isObject(data)) throw new SpecError('spec must be a JSON object');
  const name = String(data.name || 'model');
  let rig = String(data.rig || '');
  if (rig === 'None') rig = '';
  if (rig && !RIGS.includes(rig)) throw new SpecError(`rig must be one of ${RIGS.join(', ')} (or none), got ${repr(rig)}`);
  const defaults: JsonObject = isObject(data.defaults) ? data.defaults : {};
  const seen = new Set<string>();
  let counter = 0;
  const ignored: string[] = IGNORED_TOP_KEYS.filter((k) => k in data);

  const unique = (nm: unknown, prefix: string) => {
    counter++;
    const n = String(nm || `${prefix}${counter}`);
    if (seen.has(n)) throw new SpecError(`duplicate name ${repr(n)}`);
    seen.add(n);
    return n;
  };
  const file = (owner: string, key: string, path: unknown): string => {
    if (!path) return '';
    if (typeof path !== 'string') throw new SpecError(`${owner}: ${key} must be a file path`);
    if (options.hasFile && !options.hasFile(path)) throw new SpecError(`${owner}: ${key} file not found: ${path}`);
    return path;
  };

  const parseTube = (raw: JsonObject): Part => {
    const merged: JsonObject = { ...defaults, ...raw };
    const pname = unique(merged.name, 'part');
    const unknown = Object.keys(merged).filter((k) => !PART_KEYS.has(k));
    if (unknown.length) throw new SpecError(`part ${repr(pname)}: unknown keys ${repr(unknown.sort())}`);
    const nodes = cleanNodes(pname, merged.nodes);
    const loop = bool(merged.loop, false);
    const edgeCount = nodes.length - 1 + (loop && nodes.length > 2 ? 1 : 0);
    const imp = file(`part ${repr(pname)}`, 'import', merged.import);
    if (imp && nodes.length < 2) throw new SpecError(`part ${repr(pname)}: an imported mesh needs a spine of >= 2 nodes`);
    const role = String(merged.role ?? 'Model');
    if (!ROLES.includes(role)) throw new SpecError(`part ${repr(pname)}: role must be one of ${ROLES.join(', ')} (an imported mesh: "import")`);
    const p = `part ${repr(pname)}`;
    return {
      kind: 'part',
      name: pname,
      nodes,
      nodeDeform: nodeDeform(merged.nodes),
      bones: cleanBones(pname, merged.bones, edgeCount),
      mirror: bool(merged.mirror, false),
      color: merged.color === null ? 'none' : normColor(merged.color ?? '#e0e0e0'),
      cutFace: parseCutFace(pname, merged.cutFace ?? 'Quad'),
      rounded: bool(merged.rounded, true),
      subdivided: bool(merged.subdivided, true),
      chamfered: bool(merged.chamfered, false),
      deformThickness: num(p, 'deformThickness', merged.deformThickness, 1),
      deformWidth: num(p, 'deformWidth', merged.deformWidth, 1),
      cutRotation: num(p, 'cutRotation', merged.cutRotation, 0),
      metallic: num(p, 'metallic', merged.metallic, 0),
      roughness: num(p, 'roughness', merged.roughness, 1),
      emissive: num(p, 'emissive', merged.emissive, 0),
      slot: checkSlot(pname, merged.slot),
      combine: checkCombine(pname, merged.combine),
      loop,
      smooth: merged.smooth === null ? undefined : num(p, 'smooth', merged.smooth, 60),
      flatten: parseFlatten(pname, merged.flatten),
      deformUnified: bool(merged.deformUnified, false),
      interpolate: bool(merged.interpolate, true),
      hard: bool(merged.hard, false),
      disabled: bool(merged.disabled, false),
      image: file(p, 'image', merged.image),
      target: imp ? 'ImportedModel' : role,
      importPath: imp,
      fillInterior: false,
      attrs: stringAttrs(p, 'attrs', merged.attrs),
      componentAttrs: stringAttrs(p, 'componentAttrs', merged.componentAttrs),
    };
  };

  const parseMember = (raw0: Json, gname: string, i: number, target: string, material: JsonObject): Part => {
    const raw: JsonObject = Array.isArray(raw0) ? { nodes: raw0 } : isObject(raw0) ? raw0 : {};
    const unknown = Object.keys(raw).filter((k) => !MEMBER_KEYS.has(k));
    if (unknown.length) throw new SpecError(`${repr(gname)} member ${i}: unknown keys ${repr(unknown.sort())}`);
    const pname = unique(raw.name || `${gname}_${i}`, 'member');
    const closed = bool(raw.closed, false) && target === 'StitchingLoop';
    const nodes = cleanNodes(pname, raw.nodes, 2);
    const edgeCount = nodes.length - 1 + (closed && nodes.length > 2 ? 1 : 0);
    const p = `part ${repr(pname)}`;
    return {
      kind: 'part',
      name: pname,
      nodes,
      nodeDeform: nodeDeform(raw.nodes),
      bones: cleanBones(pname, raw.bones, edgeCount),
      mirror: false,
      color: raw.color === null ? 'none' : raw.color ? normColor(raw.color) : '',
      cutFace: 'Quad',
      rounded: false,
      subdivided: false,
      chamfered: false,
      deformThickness: 1,
      deformWidth: 1,
      cutRotation: 0,
      metallic: num(p, 'metallic', material.metallic, 0),
      roughness: num(p, 'roughness', material.roughness, 1),
      emissive: num(p, 'emissive', material.emissive, 0),
      slot: '',
      combine: 'Normal',
      loop: closed,
      smooth: undefined,
      flatten: {},
      deformUnified: false,
      interpolate: true,
      hard: false,
      disabled: bool(raw.disabled, false),
      image: '',
      target,
      importPath: '',
      fillInterior: bool(raw.fillInterior, false),
      attrs: stringAttrs(p, 'attrs', raw.attrs),
      componentAttrs: stringAttrs(p, 'componentAttrs', raw.componentAttrs),
    };
  };

  const parseElement = (raw: Json): Element => {
    if (!isObject(raw)) throw new SpecError(`each entry of parts must be an object, got ${repr(raw)}`);
    if ('group' in raw) {
      const unknown = Object.keys(raw).filter((k) => !GROUP_KEYS.has(k));
      if (unknown.length) throw new SpecError(`group ${repr(raw.name)}: unknown keys ${repr(unknown.sort())}`);
      const gname = unique(raw.name, 'group');
      if (!Array.isArray(raw.group)) throw new SpecError(`group ${repr(gname)}: group must be a list of parts`);
      const children = raw.group.map(parseElement);
      if (!children.length) throw new SpecError(`group ${repr(gname)} is empty`);
      const slot = checkSlot(gname, raw.slot);
      if ('wrap' in raw && 'skin' in raw) throw new SpecError(`group ${repr(gname)}: has both "wrap" and "skin" (its old name); keep only "wrap"`);
      const wrap = checkWrap(gname, raw.wrap ?? raw.skin);
      const hasWrap = Object.keys(wrap).length > 0;
      // a wrap group is one surface: the slot goes on the group itself
      if (slot && !hasWrap) inheritSlot(children, slot);
      return {
        kind: 'group',
        name: gname,
        children,
        stitch: '',
        combine: checkCombine(gname, raw.combine),
        color: raw.color === null ? 'none' : raw.color ? normColor(raw.color) : '',
        smooth: raw.smooth === null ? undefined : num(`group ${repr(gname)}`, 'smooth', raw.smooth ?? defaults.smooth, hasWrap ? 0 : 60),
        image: file(`group ${repr(gname)}`, 'image', raw.image),
        slot,
        frontClosed: false,
        backClosed: false,
        sideClosed: false,
        targetSegments: 0,
        backCloseDepthRatio: undefined,
        backCloseSharpness: undefined,
        mirror: false,
        wrap,
        attrs: stringAttrs(`group ${repr(gname)}`, 'attrs', raw.attrs),
      };
    }
    if ('stitch' in raw) {
      const kind = raw.stitch;
      if (kind !== 'lines' && kind !== 'loops') throw new SpecError(`stitch must be "lines" or "loops", got ${repr(kind)}`);
      const keys = kind === 'lines' ? LINES_KEYS : LOOPS_KEYS;
      const unknown = Object.keys(raw).filter((k) => !keys.has(k));
      if (unknown.length) throw new SpecError(`stitch ${kind} ${repr(raw.name)}: unknown keys ${repr(unknown.sort())}`);
      const gname = unique(raw.name, 'stitch');
      const members = raw[kind];
      if (members !== undefined && !Array.isArray(members)) throw new SpecError(`stitch ${kind} ${repr(gname)}: ${kind} must be a list`);
      const target = kind === 'lines' ? 'StitchingLine' : 'StitchingLoop';
      const material: JsonObject = Object.fromEntries(STITCH_MATERIAL_KEYS.filter((k) => k in raw).map((k) => [k, raw[k]]));
      const children = (members ?? []).map((m, i) => parseMember(m, gname, i, target, material));
      if (kind === 'lines' && children.length < 2) throw new SpecError(`stitch lines ${repr(gname)} needs at least 2 lines`);
      if (kind === 'loops' && !children.length) throw new SpecError(`stitch loops ${repr(gname)} needs at least 1 loop`);
      const g = `stitch ${repr(gname)}`;
      return {
        kind: 'group',
        name: gname,
        children,
        stitch: kind,
        combine: checkCombine(gname, raw.combine),
        color: normColor(raw.color ?? defaults.color ?? '#e0e0e0'),
        smooth: raw.smooth === null ? undefined : num(g, 'smooth', raw.smooth ?? defaults.smooth, 60),
        image: file(g, 'image', raw.image),
        slot: '',
        frontClosed: bool(raw.frontClosed, false),
        backClosed: bool(raw.backClosed, false),
        sideClosed: bool(raw.sideClosed, false),
        targetSegments: Math.trunc(num(g, 'targetSegments', raw.targetSegments, 0)),
        backCloseDepthRatio: num(g, 'backCloseDepthRatio', raw.backCloseDepthRatio, kind === 'loops' ? 1 : undefined),
        backCloseSharpness: num(g, 'backCloseSharpness', raw.backCloseSharpness, kind === 'loops' ? 0 : undefined),
        mirror: bool(raw.mirror, false),
        wrap: {},
        attrs: stringAttrs(g, 'attrs', raw.attrs),
      };
    }
    return parseTube(raw);
  };

  let rawElements: Json[];
  try {
    rawElements = expandShells(expandShapes(Array.isArray(data.parts) ? data.parts : []), defaults);
  } catch (error) {
    if (error instanceof ShapeError) throw new SpecError(error.message);
    throw error;
  }
  const elements = rawElements.map(parseElement);
  if (!elements.length) throw new SpecError('spec has no parts');

  const animations: Animation[] = [];
  const rawAnimations = data.animations ?? [];
  if (!Array.isArray(rawAnimations)) throw new SpecError('animations must be a list');
  for (let a of rawAnimations) {
    if (typeof a === 'string') a = { type: a };
    if (!isObject(a) || typeof a.type !== 'string' || !a.type) throw new SpecError(`each animation is a type name or {"type": ..., "name": ..., "params": {...}}, got ${repr(a)}`);
    if (a.type === 'Pose') {
      ignored.push(`animation ${repr(a.name ?? 'Pose')} (Pose clips)`);
      continue;
    }
    const known = new Set(['type', 'name', 'params', 'events']);
    const unknown = Object.keys(a).filter((k) => !known.has(k));
    if (unknown.length) throw new SpecError(`animation ${repr(a.name ?? a.type)}: unknown keys ${repr(unknown.sort())}`);
    if ('events' in a) ignored.push(`animation ${repr(a.name ?? a.type)} events`);
    const nm = String(a.name || a.type.replace(/^(Biped|Quadruped|Bird|Fish|Insect|Snake|Spider)/, '').toLowerCase() || a.type);
    const params: Record<string, string> = {};
    if (a.params !== undefined && !isObject(a.params)) throw new SpecError(`animation ${repr(nm)}: params must be an object`);
    for (const [k, v] of Object.entries(a.params ?? {})) {
      if (['id', 'name', 'type'].includes(k)) continue;
      params[k] = typeof v === 'string' ? v : typeof v === 'boolean' ? String(v) : formatNumber(Number(v));
    }
    animations.push({ type: a.type, name: nm, params });
  }

  return {
    name,
    elements,
    rig,
    animations,
    headHasEyelids: bool(data.headHasEyelids, false),
    autoOrder: bool(data.autoOrder, true),
    canvasAttrs: stringAttrs('spec', 'canvasAttrs', data.canvasAttrs),
    ignored,
  };
}

/** Every node-bearing part, depth first (tubes, imported, stitch members). */
export function specParts(elements: Element[]): Part[] {
  const out: Part[] = [];
  const walk = (items: Element[]) => {
    for (const e of items) if (e.kind === 'group') walk(e.children);
    else out.push(e);
  };
  walk(elements);
  return out;
}

export function specGroups(elements: Element[]): Group[] {
  const out: Group[] = [];
  const walk = (items: Element[]) => {
    for (const e of items) {
      if (e.kind !== 'group') continue;
      out.push(e);
      walk(e.children);
    }
  };
  walk(elements);
  return out;
}

/** As upstream writes numbers (six decimals). */
export function formatNumber(value: number): string {
  return (Object.is(value, -0) ? 0 : value).toFixed(6);
}

// ---------------------------------------------------------------------------------
// The cross-section frame Dust3D computes for a chain, for flatten (and shapes).

type V3 = number[];
const sub = (a: V3, b: V3) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit(v: V3): V3 {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-12 ? [v[0] / n, v[1] / n, v[2] / n] : [0, 0, 0];
}

/**
 * Replicates dust3d::BaseNormal::calculateTubeBaseNormal and TubeMeshBuilder's u/v:
 * u is scaled by deformWidth, v by deformThickness (cutRotation 0). Undefined for one node.
 */
export function tubeAxes(nodes: number[][]): [V3, V3] | undefined {
  const pts = nodes.map((n) => n.slice(0, 3));
  if (pts.length < 2) return undefined;
  const dirs = pts.slice(1).map((b, i) => unit(sub(b, pts[i])));
  let base = [0, 0, 0];
  for (let i = 0; i + 1 < dirs.length; i++) {
    const [a, b] = [dirs[i], dirs[i + 1]];
    if (Math.abs(dot(a, b)) < 0.966) {
      const c = cross([-a[0], -a[1], -a[2]], b);
      base = [base[0] + c[0], base[1] + c[1], base[2] + c[2]];
    }
  }
  if (base.every((c) => Math.abs(c) < 1e-12)) {
    for (const d of dirs.length > 1 ? dirs.slice(0, -1) : dirs) {
      const abs = d.map(Math.abs);
      let idx = 0;
      for (let i = 1; i < 3; i++) if (abs[i] >= abs[idx]) idx = i; // ties: the later axis (Python's max key)
      const sign = d[idx] < 0 ? -1 : 1;
      const next = [0, 0, 0];
      next[(idx + 1) % 3] = 1;
      const c = unit(cross(d, next));
      base = [base[0] + sign * c[0], base[1] + sign * c[1], base[2] + sign * c[2]];
    }
  }
  let u = unit(base);
  const forward = unit(sub(pts[pts.length - 1], pts[0]));
  const v = unit(cross(forward, u));
  u = unit(cross(v, forward));
  return [u, v];
}

/** World-axis flatten factors as deformWidth / deformThickness (and notes on what could not apply). */
export function resolveFlatten(p: Part): { width: number; thickness: number; notes: string[] } {
  let [width, thickness] = [p.deformWidth, p.deformThickness];
  const notes: string[] = [];
  if (!Object.keys(p.flatten).length) return { width, thickness, notes };
  const axes = tubeAxes(p.nodes);
  if (!axes) return { width, thickness, notes: [`part ${repr(p.name)}: flatten ignored on a single-node part`] };
  const [u, v] = axes;
  const units: Record<string, V3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  for (const [axis, amount] of Object.entries(p.flatten)) {
    const cu = Math.abs(dot(u, units[axis]));
    const cv = Math.abs(dot(v, units[axis]));
    if (Math.max(cu, cv) < 0.5) {
      notes.push(`part ${repr(p.name)}: flatten ${axis} is along the chain direction and cannot be applied`);
      continue;
    }
    if (cu >= cv) width = amount;
    else thickness = amount;
  }
  return { width, thickness, notes };
}

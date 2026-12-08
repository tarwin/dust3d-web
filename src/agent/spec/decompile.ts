// A Dust3D document as a spec, so an agent can read and edit any model in its own terms.
// A port of upstream Dust3D's tools/agent_modeling/dust3d_agent/decompile.py (MIT),
// extended to keep what the spec has no key for (`attrs`, `componentAttrs`,
// `canvasAttrs`), so compiling the result again gives the same mesh.

import { type Attrs, type Snapshot, splitIds } from '../../document/snapshot.ts';
import { ASSET_REF, splitComponentName } from './compile.ts';
import { type JsonObject, type Json, WRAP_ATTRS, WRAP_PATTERNS } from './model.ts';

const PART_KNOWN = new Set([
  'id', 'name', 'visible', 'locked', 'disabled', 'xMirrored', 'subdived', 'rounded', 'chamfered', 'target', 'cutFace',
  'cutRotation', 'deformThickness', 'deformWidth', 'deformUnified', 'interpolated', 'hard', 'metallic', 'roughness',
  'emissive', 'importedModelId', 'fillLoopInterior',
]);
const COMPONENT_KNOWN = new Set([
  'id', 'name', 'linkData', 'linkDataType', 'children', 'expanded', 'combineMode', 'color', 'smoothCutoffDegrees',
  'colorImageId', 'frontClosed', 'backClosed', 'sideClosed', 'targetSegments', 'backCloseDepthRatio', 'backCloseSharpness',
  'wrap', 'wrapKeep', 'wrapBindTo', 'wrapPattern', 'wrapPatternColor', ...Object.values(WRAP_ATTRS),
]);
// a stitch member's component: the spec has keys for its colour only
const MEMBER_COMPONENT_KNOWN = new Set(['id', 'name', 'linkData', 'linkDataType', 'children', 'expanded', 'combineMode', 'color']);
const NODE_KNOWN = new Set(['id', 'partId', 'x', 'y', 'z', 'radius', 'deformWidth', 'deformThickness']);
const CANVAS_KNOWN = new Set(['originX', 'originY', 'originZ', 'rigType', 'headHasEyelids']);

const r6 = (v: number) => Number(v.toFixed(6));
const isTrue = (v: string | undefined) => v === 'true' || v === 'True' || v === '1';

/** '#aarrggbb' as '#rrggbb' when opaque. */
function rgb(color: string): string {
  const c = color.trim().toLowerCase();
  return c.length === 9 && c.startsWith('#ff') ? `#${c.slice(3)}` : c;
}

const swapSide = (bone: string) => bone.replace(/Left/g, '\0').replace(/Right/g, 'Left').replace(/\0/g, 'Right');
const without = (o: JsonObject, ...keys: string[]) => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))));
const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** Is m the copy compile writes for a mirrored stitched-lines group g (lines reversed, x negated, Left/Right swapped)? */
function isStitchMirror(g: JsonObject, m: JsonObject): boolean {
  const a = g.lines as JsonObject[];
  const b = m.lines as JsonObject[];
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  if (without(g, 'name', 'lines') !== without(m, 'name', 'lines')) return false;
  return a.every((line, i) => {
    const copy = b[a.length - 1 - i];
    if (copy.name !== `${line.name}~mirror` || without(line, 'name', 'nodes', 'bones') !== without(copy, 'name', 'nodes', 'bones')) return false;
    const bones = line.bones as string[] | undefined;
    if (JSON.stringify(bones?.map(swapSide)) !== JSON.stringify(copy.bones)) return false;
    const [p, q] = [line.nodes as number[][], copy.nodes as number[][]];
    return p.length === q.length && p.every((n, j) => n.length === q[j].length && n.every((v, k) => same(k === 0 ? -v : v, q[j][k])));
  });
}

/** Mirrored stitched-lines groups come back as two groups, X and X~mirror: fold them into X with mirror: true. */
function foldStitchMirrors(items: Json[]) {
  for (const e of items) if (e && typeof e === 'object' && !Array.isArray(e) && Array.isArray(e.group)) foldStitchMirrors(e.group);
  for (let i = 0; i < items.length; i++) {
    const g = items[i] as JsonObject;
    if (!g || g.stitch !== 'lines' || g.mirror) continue;
    const j = items.findIndex((m) => !!m && typeof m === 'object' && !Array.isArray(m) && m.name === `${g.name}~mirror` && m.stitch === 'lines');
    if (j < 0 || !isStitchMirror(g, items[j] as JsonObject)) continue;
    g.mirror = true;
    items.splice(j, 1);
    if (j < i) i--;
  }
}

export interface DecompileResult {
  spec: JsonObject;
  warnings: string[];
}

export function decompileSnapshot(s: Snapshot, name = 'model'): DecompileResult {
  const warnings: string[] = [];
  const num = (v: string | undefined) => Number(v ?? 0);
  const [ox, oy, oz] = [num(s.canvas.originX), num(s.canvas.originY), num(s.canvas.originZ)];
  const used = new Set<string>();
  const groupNames = new Map<string, string>();
  const short = (id: string) => id.replace(/[{}]/g, '').slice(0, 8);

  const nodesByPart = new Map<string, string[]>();
  for (const [id, n] of s.nodes) {
    const list = nodesByPart.get(n.partId) ?? [];
    list.push(id);
    nodesByPart.set(n.partId, list);
    for (const k of Object.keys(n)) if (!NODE_KNOWN.has(k)) warnings.push(`node ${id}: attribute ${k} is not kept`);
  }
  const edgesByPart = new Map<string, Attrs[]>();
  for (const e of s.edges.values()) {
    const list = edgesByPart.get(e.partId) ?? [];
    list.push(e);
    edgesByPart.set(e.partId, list);
  }

  const uniq = (nm: string) => {
    let out = nm;
    for (let i = 2; used.has(out); i++) out = `${nm}_${i}`;
    used.add(out);
    return out;
  };

  /** A part's nodes along its edges: [node ids, bone per edge, closed]. */
  const chainOf = (partId: string): [string[], string[], boolean] => {
    const nodes = nodesByPart.get(partId) ?? [];
    const next = new Map<string, [string, string]>();
    const indegree = new Map(nodes.map((n) => [n, 0]));
    for (const e of edgesByPart.get(partId) ?? []) {
      if (next.has(e.from)) warnings.push(`part ${partId} branches at node ${e.from}; the spec keeps one chain`);
      next.set(e.from, [e.to, e.boneName ?? '']);
      indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
    }
    let starts = nodes.filter((n) => !indegree.get(n));
    let loop = false;
    if (!starts.length) {
      // a loop: the core starts it at its smallest node id (the compiler gives ids in chain order)
      starts = [...nodes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, 1);
      loop = nodes.length > 2;
    }
    const chain: string[] = [];
    const bones: string[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = starts[0];
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      chain.push(cur);
      const step = next.get(cur);
      if (!step) break;
      const [to, bone] = step;
      if (seen.has(to)) {
        if (loop) bones.push(bone);
        break;
      }
      bones.push(bone);
      cur = to;
    }
    if (seen.size < nodes.length) warnings.push(`part ${partId}: ${nodes.length - seen.size} node(s) off its main chain are not kept`);
    return [chain, bones, loop];
  };

  const nodeList = (chain: string[]): number[][] => {
    const rows = chain.map((id) => {
      const n = s.nodes.get(id)!;
      return [r6(num(n.x) - ox), r6(oy - num(n.y)), r6(oz - num(n.z)), r6(num(n.radius))];
    });
    if (chain.some((id) => s.nodes.get(id)!.deformWidth || s.nodes.get(id)!.deformThickness)) {
      chain.forEach((id, i) => {
        const n = s.nodes.get(id)!;
        rows[i].push(r6(Number(n.deformWidth || 1)), r6(Number(n.deformThickness || 1)));
      });
    }
    return rows;
  };


  const extra = (attrs: Attrs, known: Set<string>): Record<string, string> | undefined => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (known.has(k) || k.startsWith('__')) continue;
      out[k] = v;
    }
    return Object.keys(out).length ? out : undefined;
  };

  const tube = (c: Attrs, p: Attrs, partId: string): JsonObject => {
    const [chain, bones, loop] = chainOf(partId);
    const [compName, slot] = splitComponentName(c.name ?? '');
    const sp: JsonObject = { name: cutFaceNames.get(partId) ?? uniq(p.name || compName || `part_${short(partId)}`), nodes: nodeList(chain) };
    if (bones.some(Boolean)) sp.bones = bones;
    if (isTrue(p.xMirrored)) sp.mirror = true;
    if (slot) sp.slot = slot;
    sp.color = c.color ? rgb(c.color) : null; // none: the core's default
    if ((c.combineMode ?? 'Normal') !== 'Normal') sp.combine = c.combineMode;
    sp.smooth = c.smoothCutoffDegrees ? r6(Number(c.smoothCutoffDegrees)) : 0;
    if (c.colorImageId) sp.image = ASSET_REF + c.colorImageId;
    const target = p.target || 'Model';
    if (target === 'ImportedModel') sp.import = ASSET_REF + (p.importedModelId ?? '');
    else if (target !== 'Model') sp.role = target;
    const cf = p.cutFace;
    if (cf === 'Pentagon' || cf === 'Hexagon' || cf === 'Triangle') sp.cutFace = cf;
    else if (cf && cf.startsWith('{')) {
      if (cutFaceNames.has(cf)) sp.cutFace = { part: cutFaceNames.get(cf)! };
      else warnings.push(`part ${partId}: its cut face part ${cf} is not in the component tree; it becomes Quad`);
    }
    if (isTrue(p.rounded) !== true) sp.rounded = false;
    if (isTrue(p.subdived) !== true) sp.subdivided = false;
    if (isTrue(p.chamfered)) sp.chamfered = true;
    for (const k of ['deformThickness', 'deformWidth', 'cutRotation', 'metallic', 'roughness', 'emissive']) if (p[k]) sp[k] = r6(Number(p[k]));
    if (isTrue(p.deformUnified)) sp.deformUnified = true;
    if (p.interpolated === 'false') sp.interpolate = false;
    if (isTrue(p.hard)) sp.hard = true;
    if (loop) sp.loop = true;
    if (isTrue(p.disabled)) sp.disabled = true;
    const partExtra = extra(p, PART_KNOWN) ?? {};
    if (p.visible && p.visible !== 'true') partExtra.visible = p.visible;
    if (p.locked && p.locked !== 'false') partExtra.locked = p.locked;
    if (Object.keys(partExtra).length) sp.attrs = partExtra;
    const componentExtra = extra(c, COMPONENT_KNOWN);
    if (componentExtra) sp.componentAttrs = componentExtra;
    return sp;
  };

  const member = (c: Attrs, p: Attrs, partId: string, target: string): JsonObject => {
    const [chain, bones, loop] = chainOf(partId);
    const m: JsonObject = { name: uniq(p.name || c.name || `m_${short(partId)}`), nodes: nodeList(chain) };
    if (bones.some(Boolean)) m.bones = bones;
    m.color = c.color ? rgb(c.color) : null; // none, not the group's
    if (target === 'StitchingLoop') {
      if (loop) m.closed = true;
      if (isTrue(p.fillLoopInterior)) m.fillInterior = true;
    }
    if (isTrue(p.disabled)) m.disabled = true;
    const attrs = extra(p, new Set([...PART_KNOWN, 'visible', 'locked']));
    if (attrs) m.attrs = attrs;
    const componentExtra = extra(c, MEMBER_COMPONENT_KNOWN);
    if (componentExtra) m.componentAttrs = componentExtra;
    return m;
  };

  // Cut face parts keep their own nodes (as parts with role CutFace); the parts using one
  // refer to it by name. Named first, so a part can refer to one later in the tree.
  const cutFaceNames = new Map<string, string>();
  for (const c of s.components.values()) {
    const p = c.linkDataType === 'partId' ? s.parts.get(c.linkData) : undefined;
    if (p?.target === 'CutFace') cutFaceNames.set(c.linkData, uniq(p.name || splitComponentName(c.name ?? '')[0] || `cutface_${short(c.linkData)}`));
  }

  const element = (componentId: string): JsonObject | undefined => {
    const c = s.components.get(componentId);
    if (!c) return undefined;
    if (c.linkDataType === 'partId') {
      const partId = c.linkData;
      const p = s.parts.get(partId);
      if (!p) return undefined;
      const target = p.target || 'Model';
      if (target === 'StitchingLine' || target === 'StitchingLoop') {
        warnings.push(`part ${partId} (${target}) outside a stitch group is not kept`);
        return undefined;
      }
      return tube(c, p, partId);
    }
    const kids = splitIds(c.children).filter((id) => s.components.has(id));
    const kinds = kids.map((id) => {
      const k = s.components.get(id)!;
      return k.linkDataType === 'partId' ? (s.parts.get(k.linkData)?.target || 'Model') : 'Group';
    });
    const [rawName, slot] = splitComponentName(c.name ?? '');
    const isWrap = c.wrap === 'Skin' || c.wrap === 'Cloth';
    const gname = uniq((isWrap || !slot ? rawName : c.name) || `group_${short(componentId)}`);
    groupNames.set(componentId, gname);
    const common: JsonObject = { name: gname };
    if (isWrap) {
      const wrap: JsonObject = { mode: c.wrap === 'Cloth' ? 'cloth' : 'creature' };
      for (const [k, attr] of Object.entries(WRAP_ATTRS)) if (c[attr]) wrap[k] = k === 'faces' ? Math.trunc(Number(c[attr])) : r6(Number(c[attr]));
      if (c.wrapBindTo) wrap.bindTo = c.wrapBindTo; // a group's name, resolved below
      if (c.wrapKeep === 'true' || c.wrapKeep === 'false') wrap.keep = c.wrapKeep === 'true';
      const pattern = Object.entries(WRAP_PATTERNS).find(([, v]) => v === c.wrapPattern)?.[0];
      if (pattern) {
        wrap.pattern = pattern;
        if (c.wrapPatternColor) wrap.patternColor = c.wrapPatternColor;
      }
      common.wrap = wrap;
      if (slot) common.slot = slot;
    }
    if ((c.combineMode ?? 'Normal') !== 'Normal') common.combine = c.combineMode;
    if (c.color) common.color = rgb(c.color);
    common.smooth = c.smoothCutoffDegrees ? r6(Number(c.smoothCutoffDegrees)) : 0;
    if (c.colorImageId) common.image = ASSET_REF + c.colorImageId;
    const attrs = extra(c, COMPONENT_KNOWN);
    if (attrs) common.attrs = attrs;
    const stitchKind = kinds.find((k) => k === 'StitchingLine' || k === 'StitchingLoop');
    if (stitchKind && kinds.every((k) => k === stitchKind)) {
      const key = stitchKind === 'StitchingLine' ? 'lines' : 'loops';
      const g: JsonObject = { ...common, stitch: key };
      delete g.wrap;
      delete g.slot;
      g[key] = kids.map((id) => {
        const k = s.components.get(id)!;
        return member(k, s.parts.get(k.linkData)!, k.linkData, stitchKind);
      });
      if (stitchKind === 'StitchingLine') {
        for (const flag of ['frontClosed', 'backClosed', 'sideClosed']) if (c[flag] === 'true') g[flag] = true;
      } else {
        if (c.backClosed === 'true') g.backClosed = true;
        for (const k of ['backCloseDepthRatio', 'backCloseSharpness']) if (c[k]) g[k] = r6(Number(c[k]));
      }
      const segments = Math.trunc(Number(c.targetSegments || 0));
      if (segments) g.targetSegments = segments;
      return g;
    }
    if (stitchKind) warnings.push(`group ${gname} mixes stitched members with other parts; its stitched members are not kept`);
    const children = kids.map(element).filter((e): e is JsonObject => !!e);
    if (!children.length) return undefined;
    return { ...common, group: children };
  };

  const parts = splitIds(s.rootComponent.children).map(element).filter((e): e is JsonObject => !!e);
  foldStitchMirrors(parts);
  const resolveBind = (items: Json[]) => {
    for (const e of items) {
      if (!e || typeof e !== 'object' || Array.isArray(e) || !Array.isArray(e.group)) continue;
      const wrap = e.wrap as JsonObject | undefined;
      if (wrap?.bindTo) {
        const target = groupNames.get(String(wrap.bindTo));
        if (target) wrap.bindTo = target;
        else {
          warnings.push(`group ${e.name}: wrap bindTo ${wrap.bindTo} is not a group; dropped`);
          delete wrap.bindTo;
        }
      }
      resolveBind(e.group);
    }
  };
  resolveBind(parts);

  const spec: JsonObject = { name, autoOrder: false, parts };
  if (s.canvas.rigType && s.canvas.rigType !== 'None') spec.rig = s.canvas.rigType;
  if (isTrue(s.canvas.headHasEyelids)) spec.headHasEyelids = true;
  const canvasExtra = extra(s.canvas, CANVAS_KNOWN);
  if (canvasExtra) spec.canvasAttrs = canvasExtra;
  const animations: Json[] = [];
  for (const a of s.animations.values()) {
    const { id: _id, name: animationName, type, ...params } = a;
    animations.push(Object.keys(params).length ? { type, name: animationName, params } : { type, name: animationName });
  }
  if (animations.length) spec.animations = animations;
  return { spec, warnings: [...new Set(warnings)] };
}

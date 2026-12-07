// A ModelSpec as a Dust3D document (Snapshot). A port of upstream Dust3D's
// tools/agent_modeling/dust3d_agent/ds3.py build_document (MIT), writing the editor's
// Snapshot directly. Ids are deterministic (uuid.ts), so compiling an edited spec again
// changes only what changed.

import { type Attrs, type Snapshot, emptySnapshot } from '../../document/snapshot.ts';
import { type Element, type Group, type ModelSpec, type Part, SpecError, WRAP_ATTRS, WRAP_MODES, WRAP_PATTERNS, formatNumber, resolveFlatten, specGroups, specParts } from './model.ts';
import { sha1Hex, stableId } from './uuid.ts';

const CENTER_NUDGE = 0.001;
const SLOT_MARK = ' @';
/** A spec image or import that names an asset already in the document. */
export const ASSET_REF = 'asset:';

export interface CompileOptions {
  /** where the canvas origin goes (keep an open document's, so its nodes stay put in the editor) */
  origin?: { x: number; y: number; z: number };
  /** the bytes of files the spec refers to by path (image, import) */
  files?: Map<string, Uint8Array>;
  /** ids of the assets the document already has (for "asset:{id}" references) */
  assetIds?: Set<string>;
}

export interface CompileResult {
  snapshot: Snapshot;
  /** assets the snapshot uses that are not in the document yet (images/<id>.png, models/<id>.glb) */
  assets: { name: string; data: Uint8Array }[];
  /** part name -> [part id, node ids...] */
  ids: Map<string, string[]>;
}

/** A part's component name: an equipment slot rides along as a suffix ("vest @armor/2"). */
export function componentName(name: string, slot = ''): string {
  return slot ? name + SLOT_MARK + slot : name;
}

/** (name, slot) from a component name. */
export function splitComponentName(name: string): [string, string] {
  const at = (name || '').lastIndexOf(SLOT_MARK);
  return at >= 0 ? [name.slice(0, at).trim(), name.slice(at + SLOT_MARK.length).trim()] : [name || '', ''];
}

const swapSide = (bone: string) => bone.replace(/Left/g, '\0').replace(/Right/g, 'Left').replace(/\0/g, 'Right');
const fmt = formatNumber;
const bool = (v: boolean) => (v ? 'true' : 'false');

/** Where the world origin goes on the editing canvas: the front profile at the left, the side profile after it. */
export function canvasOrigin(spec: ModelSpec): { x: number; y: number; z: number } {
  const nodes = specParts(spec.elements).flatMap((p) => p.nodes);
  if (!nodes.length) return { x: 1, y: 1, z: 2 };
  const xs = Math.max(...nodes.map((n) => Math.abs(n[0]) + n[3]));
  const ys = Math.max(...nodes.map((n) => n[1] + n[3]));
  const zs = Math.max(...nodes.map((n) => n[2] + n[3]));
  const x = 0.1 + xs;
  return { x, y: 0.1 + ys, z: x + xs + 0.15 + zs };
}

export function compileSpec(spec: ModelSpec, options: CompileOptions = {}): CompileResult {
  const s = emptySnapshot();
  const origin = options.origin ?? canvasOrigin(spec);
  const { x: ox, y: oy, z: oz } = origin;
  Object.assign(s.canvas, spec.canvasAttrs, { originX: fmt(ox), originY: fmt(oy), originZ: fmt(oz) });
  if (spec.rig) s.canvas.rigType = spec.rig;
  if (spec.headHasEyelids) s.canvas.headHasEyelids = 'true';
  const uid = (...names: string[]) => stableId(spec.name, ...names);
  const ids = new Map<string, string[]>();
  const assets: CompileResult['assets'] = [];
  const fileIds = new Map<string, string>();
  const cutFaceIds = new Map<string, string>();
  const extraRoot: string[] = [];

  const assetId = (path: string, folder: 'images' | 'models', ext: string): string => {
    if (path.startsWith(ASSET_REF)) {
      const id = path.slice(ASSET_REF.length);
      if (options.assetIds && !options.assetIds.has(id)) throw new SpecError(`${path}: no such asset in the document`);
      return id;
    }
    const known = fileIds.get(path);
    if (known) return known;
    const data = options.files?.get(path);
    if (!data) throw new SpecError(`file not provided: ${path}`);
    const id = `{${stableId('asset', sha1Hex(data)).slice(1, -1)}}`;
    assets.push({ name: `${folder}/${id}.${ext}`, data });
    fileIds.set(path, id);
    return id;
  };

  const addComponent = (attrs: Attrs, children: string[] = []): string => {
    s.components.set(attrs.id, { ...attrs, children: children.join(',') });
    return attrs.id;
  };

  const cutFaceParts = new Set(specParts(spec.elements).filter((p) => p.target === 'CutFace').map((p) => p.name));
  /** A target=CutFace part for a custom profile (once per distinct profile), or the one named; its id. */
  const cutFacePart = (owner: string, profile: number[][] | { stroke: number[][] } | { part: string }): string => {
    if (!Array.isArray(profile) && 'part' in profile) {
      if (!cutFaceParts.has(profile.part)) throw new SpecError(`part ${JSON.stringify(owner)}: cutFace part ${JSON.stringify(profile.part)} is not a part with role CutFace`);
      return uid('part', profile.part);
    }
    const key = JSON.stringify(profile);
    const known = cutFaceIds.get(key);
    if (known) return known;
    const tag = `cutface${cutFaceIds.size}`;
    const partId = uid('part', tag);
    cutFaceIds.set(key, partId);
    const stroke = !Array.isArray(profile);
    const pts = stroke ? (profile as { stroke: number[][] }).stroke : profile.map(([u, v]) => [u, v, 0.005]);
    const scale = 0.1; // Dust3D normalises profiles: only the shape matters
    const sortedIds = orderedIds(pts.length, (i) => uid('node', tag, String(i)));
    const nodeIds = pts.map(([u, v, r], i) => {
      const id = sortedIds[i];
      s.nodes.set(id, { id, partId, radius: fmt(r * scale), x: fmt(ox + u * scale), y: fmt(oy - v * scale), z: fmt(oz) });
      return id;
    });
    const pairs = nodeIds.slice(1).map((_, i) => [i, i + 1]);
    if (!stroke) pairs.push([nodeIds.length - 1, 0]);
    pairs.forEach(([a, b], i) => {
      const id = uid('edge', tag, String(i));
      s.edges.set(id, { id, partId, from: nodeIds[a], to: nodeIds[b] });
    });
    s.parts.set(partId, { id: partId, visible: 'true', locked: 'false', disabled: 'false', xMirrored: 'false', subdived: 'false', rounded: 'false', chamfered: 'false', target: 'CutFace' });
    extraRoot.push(addComponent({ id: uid('component', tag), name: tag, linkData: partId, linkDataType: 'partId', combineMode: 'Normal', expanded: 'false' }));
    return partId;
  };

  /** A chain's node ids, ascending: the core starts a closed loop at its smallest node id. */
  const orderedIds = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  /** A part's nodes and edges; returns the part id. */
  const emitChain = (p: Part, key: string, flipX = false): string => {
    const partId = uid('part', key);
    const sortedIds = orderedIds(p.nodes.length, (i) => uid('node', key, String(i)));
    const nodeIds = p.nodes.map(([x0, y, z, r], i) => {
      const id = sortedIds[i];
      const x = flipX ? -x0 : x0;
      // world -> canvas: canvas y grows downward, canvas z grows backward
      const attrs: Attrs = { id, partId, radius: fmt(r), x: fmt(ox + x), y: fmt(oy - y), z: fmt(oz - z) };
      const deform = p.nodeDeform[i];
      if (deform) {
        if (deform[0] !== 1) attrs.deformWidth = fmt(deform[0]);
        if (deform[1] !== 1) attrs.deformThickness = fmt(deform[1]);
      }
      s.nodes.set(id, attrs);
      return id;
    });
    const pairs = nodeIds.slice(1).map((_, i) => [i, i + 1]);
    if (p.loop && nodeIds.length > 2) pairs.push([nodeIds.length - 1, 0]);
    pairs.forEach(([a, b], i) => {
      const id = uid('edge', key, String(i));
      const edge: Attrs = { id, partId, from: nodeIds[a], to: nodeIds[b] };
      const bone = p.bones[i];
      if (bone) edge.boneName = flipX ? swapSide(bone) : bone;
      s.edges.set(id, edge);
    });
    ids.set(key, [partId, ...nodeIds]);
    return partId;
  };

  const partRecord = (p: Part, partId: string, extra: Attrs): Attrs => ({
    ...p.attrs,
    id: partId,
    visible: p.attrs.visible ?? 'true',
    locked: p.attrs.locked ?? 'false',
    disabled: bool(p.disabled),
    ...extra,
    ...(p.target === 'Model' ? {} : { target: p.target }),
  });

  const emitPart = (p: Part): string => {
    const partId = emitChain(p, p.name);
    const part = partRecord(p, partId, {
      xMirrored: bool(p.mirror),
      subdived: bool(p.subdivided),
      rounded: bool(p.rounded),
      chamfered: bool(p.chamfered),
    });
    if (p.target === 'ImportedModel') part.importedModelId = assetId(p.importPath, 'models', 'glb');
    if (typeof p.cutFace === 'string') {
      if (p.cutFace !== 'Quad') part.cutFace = p.cutFace;
    } else part.cutFace = cutFacePart(p.name, p.cutFace);
    if (p.cutRotation) part.cutRotation = fmt(p.cutRotation);
    const { width, thickness } = resolveFlatten(p);
    if (thickness !== 1) part.deformThickness = fmt(thickness);
    if (width !== 1) part.deformWidth = fmt(width);
    if (p.deformUnified) part.deformUnified = 'true';
    if (!p.interpolate) part.interpolated = 'false';
    if (p.hard) part.hard = 'true';
    if (p.metallic) part.metallic = fmt(p.metallic);
    if (p.roughness !== 1) part.roughness = fmt(p.roughness);
    if (p.emissive) part.emissive = fmt(p.emissive);
    s.parts.set(partId, part);
    const component: Attrs = {
      ...p.componentAttrs,
      id: uid('component', p.name),
      name: componentName(p.name, p.slot),
      linkData: partId,
      linkDataType: 'partId',
      combineMode: p.combine,
      expanded: p.componentAttrs.expanded ?? 'false',
    };
    if (p.color && p.color !== 'none') component.color = p.color;
    if (p.smooth !== undefined) component.smoothCutoffDegrees = fmt(p.smooth);
    if (p.image) component.colorImageId = assetId(p.image, 'images', 'png');
    return addComponent(component);
  };

  const emitMember = (m0: Part, g: Group, flipX: boolean): string => {
    let m = m0;
    const key = m.name + (flipX ? '~mirror' : '');
    if (m.target === 'StitchingLine' && m.nodes.some((n) => Math.abs(n[0]) < CENTER_NUDGE / 2)) {
      // A stitched shell exactly on x = 0 passes through the centre-plane vertices of the
      // tube parts it is unioned with; Dust3D's boolean makes non-manifold edges and slivers
      // of such coincident geometry. An invisible offset avoids it.
      m = { ...m, nodes: m.nodes.map((n) => (Math.abs(n[0]) < CENTER_NUDGE / 2 ? [CENTER_NUDGE, n[1], n[2], n[3]] : n)) };
    }
    const partId = emitChain(m, key, flipX);
    const part = partRecord(m, partId, { xMirrored: 'false', subdived: 'false', rounded: 'false', chamfered: 'false' });
    if (m.fillInterior) part.fillLoopInterior = 'true';
    if (m.metallic) part.metallic = fmt(m.metallic);
    if (m.roughness !== 1) part.roughness = fmt(m.roughness);
    if (m.emissive) part.emissive = fmt(m.emissive);
    s.parts.set(partId, part);
    const component: Attrs = {
      ...m.componentAttrs,
      id: uid('component', key),
      name: key,
      linkData: partId,
      linkDataType: 'partId',
      combineMode: 'Normal',
      expanded: m.componentAttrs.expanded ?? 'false',
    };
    // stitching loops colour the surface nearest each loop with its own colour (uncoloured: white)
    const color = m.color || g.color;
    if (color && color !== 'none') component.color = color;
    return addComponent(component);
  };

  const groupNames = new Set(specGroups(spec.elements).map((g) => g.name));

  const emitGroup = (g: Group, flipX = false): string[] => {
    const key = g.name + (flipX ? '~mirror' : '');
    const component: Attrs = { ...g.attrs, id: uid('component', key), combineMode: g.combine, expanded: g.attrs.expanded ?? 'false' };
    const wrap = g.wrap;
    if (g.smooth !== undefined) component.smoothCutoffDegrees = fmt(g.smooth);
    if (g.color) component.color = g.color;
    if (Object.keys(wrap).length) {
      component.wrap = WRAP_MODES[String(wrap.mode ?? 'creature')];
      if ('keep' in wrap) component.wrapKeep = wrap.keep ? 'true' : 'false';
      if (wrap.bindTo) {
        if (!groupNames.has(String(wrap.bindTo))) throw new SpecError(`group ${JSON.stringify(g.name)}: wrap bindTo ${JSON.stringify(wrap.bindTo)} is not a group`);
        component.wrapBindTo = uid('component', String(wrap.bindTo));
      }
      for (const [k, attr] of Object.entries(WRAP_ATTRS)) {
        if (k in wrap) component[attr] = k === 'faces' ? String(Math.trunc(Number(wrap[k]))) : fmt(Number(wrap[k]));
      }
      if (wrap.pattern) component.wrapPattern = WRAP_PATTERNS[String(wrap.pattern)];
      if (wrap.patternColor) component.wrapPatternColor = String(wrap.patternColor);
    }
    if (g.image) component.colorImageId = assetId(g.image, 'images', 'png');
    const children: string[] = [];
    if (g.stitch) {
      let members = g.children as Part[];
      if (g.stitch === 'lines') {
        Object.assign(component, { frontClosed: bool(g.frontClosed), backClosed: bool(g.backClosed), sideClosed: bool(g.sideClosed) });
        // mirroring reverses orientation; reversing the line order restores it
        if (flipX) members = [...members].reverse();
      } else {
        component.backClosed = bool(g.backClosed);
        if (g.backCloseDepthRatio !== undefined) component.backCloseDepthRatio = fmt(g.backCloseDepthRatio);
        if (g.backCloseSharpness !== undefined) component.backCloseSharpness = fmt(g.backCloseSharpness);
      }
      if (g.targetSegments) component.targetSegments = String(Math.trunc(g.targetSegments));
      for (const m of members) children.push(emitMember(m, g, flipX));
    } else {
      for (const c of g.children) children.push(...emitElement(c));
    }
    component.name = Object.keys(wrap).length ? componentName(key, g.slot) : key;
    const out = [addComponent(component, children)];
    if (g.stitch === 'lines' && g.mirror && !flipX) out.push(...emitGroup(g, true));
    return out;
  };

  const emitElement = (e: Element): string[] => (e.kind === 'group' ? emitGroup(e) : [emitPart(e)]);

  /**
   * Dust3D unions consecutive children with the same combine mode as one run; an
   * Uncombined child splits that run, and so do the mirrored copies Dust3D appends after
   * it. Parking Uncombined elements in a trailing group keeps the solid ones in one run.
   */
  const arrange = (items: Element[], owner: string): Element[] => {
    if (!spec.autoOrder) return items;
    const solid = items.filter((e) => e.combine !== 'Uncombined');
    const detached = items.filter((e) => e.combine === 'Uncombined');
    if (!detached.length || !solid.length) return items;
    const trailing: Group = {
      kind: 'group', name: `${owner}_uncombined`, children: detached, stitch: '', combine: 'Normal', color: '', smooth: undefined,
      image: '', slot: '', frontClosed: false, backClosed: false, sideClosed: false, targetSegments: 0,
      backCloseDepthRatio: undefined, backCloseSharpness: undefined, mirror: false, wrap: {}, attrs: {},
    };
    return [...solid, trailing];
  };
  const rearrange = (items: Element[], owner: string): Element[] =>
    arrange(
      items.map((e) => (e.kind === 'group' && !e.stitch && !e.name.endsWith('_uncombined') ? { ...e, children: rearrange(e.children, e.name) } : e)),
      owner,
    );

  const root = rearrange(spec.elements, spec.name).flatMap(emitElement);
  s.rootComponent.children = [...root, ...extraRoot].join(',');

  spec.animations.forEach((a, i) => {
    const id = uid('animation', a.name, String(i));
    s.animations.set(id, { ...a.params, id, name: a.name, type: a.type });
  });
  return { snapshot: s, assets, ids };
}

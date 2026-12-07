// The component tree (the desktop's parts panel): groups and parts in tree order, with
// colour, visibility and lock; group, ungroup and reorder; combine modes; and, for the
// part being edited, its flags, role, cut face and deform.

import type { EditorDocument } from '../document/document.ts';
import { formatNumber, isTrue, splitIds } from '../document/snapshot.ts';

export interface PartsPanelHost {
  selectedPartIds(): string[];
  /** Select these parts' nodes (added to the selection when additive). */
  selectParts(partIds: string[], additive: boolean): void;
}

const FLAGS: { key: string; label: string; title: string }[] = [
  { key: 'xMirrored', label: 'Mirror X', title: 'Mirror across the front origin (M)' },
  { key: 'subdived', label: 'Subdivide', title: 'Smooth the part by subdivision (B)' },
  { key: 'rounded', label: 'Round ends', title: 'Round the end caps (U)' },
  { key: 'chamfered', label: 'Chamfer', title: 'Bevel the cross-section edges (C)' },
  { key: 'disabled', label: 'Disabled', title: 'Keep the part out of the mesh (J)' },
];

// dust3d/base/part_target.h, in the desktop's order (component_property_widget.cc)
const ROLES: [string, string][] = [
  ['Model', 'Model'],
  ['CutFace', 'Cut face'],
  ['StitchingLine', 'Stitching line'],
  ['StitchingLoop', 'Stitching loop'],
  ['ImportedModel', 'Imported model'],
  ['Paint', 'Paint'],
  ['Hair', 'Hair'],
];

// dust3d/base/combine_mode.h
const COMBINE_MODES: [string, string, string][] = [
  ['Normal', 'Normal', ''],
  ['Inversion', 'Inversion (subtract)', '−'],
  ['Uncombined', 'Uncombined', '⊘'],
];

// CutFaceToPoints (dust3d/base/cut_face.cc)
const CUT_FACES: Record<string, [number, number][]> = {
  Quad: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  Pentagon: [[-0.6498, -0.8944], [0.6498, -0.8944], [1.05146, 0.34164], [0, 1.10557], [-1.05146, 0.34164]],
  Hexagon: [[-0.577, -1], [0.577, -1], [1.1547, 0], [0.577, 1], [-0.577, 1], [-1.1547, 0]],
  Triangle: [[-1.1527, -0.6655], [1.1527, -0.6655], [0, 1.33447]],
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const EYE = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2.2" fill="currentColor"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/><path d="M2 14L14 2" stroke="currentColor" stroke-width="1.4"/></svg>';
const LOCK = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/><path d="M5 7V5a3 3 0 016 0v2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
const UNLOCK = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/><path d="M5 7V5a3 3 0 015.6-1.5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45"/></svg>';

/** Dust3D stores colours as #AARRGGBB (QColor::HexArgb). */
export function componentColor(argb: string | undefined): string {
  if (!argb) return '#ffffff';
  const hex = argb.replace('#', '');
  return `#${hex.length === 8 ? hex.slice(2) : hex.slice(0, 6)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
}

export class PartsPanel {
  private toolbar = el('div', { className: 'tree-tools' });
  private list = el('ul', { className: 'parts-list' });
  private doc: EditorDocument;
  private host: PartsPanelHost;
  /** The group whose row was clicked last (its parts are selected). */
  private activeGroup?: string;
  /** A slider is being dragged: re-rendering would replace it under the pointer. */
  private holding = false;
  private renderPending = false;

  constructor(container: HTMLElement, doc: EditorDocument, host: PartsPanelHost) {
    this.doc = doc;
    this.host = host;
    this.list.setAttribute('aria-label', 'Parts');
    this.list.setAttribute('role', 'tree');
    container.append(this.toolbar, this.list);
  }

  setDocument(doc: EditorDocument) {
    this.doc = doc;
    this.activeGroup = undefined;
    this.render();
  }

  /** The components the toolbar acts on: the active group, else the selected parts'. */
  private targets(): string[] {
    const doc = this.doc;
    if (this.activeGroup && doc.snapshot.components.has(this.activeGroup)) {
      // still active only while exactly its parts are selected
      const inGroup = new Set(this.partsUnder(this.activeGroup));
      const selected = this.host.selectedPartIds();
      if (selected.length === inGroup.size && selected.every((id) => inGroup.has(id))) return [this.activeGroup];
    }
    this.activeGroup = undefined;
    return this.host
      .selectedPartIds()
      .map((id) => doc.componentOfPart(id))
      .filter((id): id is string => !!id);
  }

  private partsUnder(componentId: string): string[] {
    const doc = this.doc;
    const out: string[] = [];
    const walk = (id: string) => {
      const component = doc.snapshot.components.get(id);
      if (!component) return;
      if (component.linkDataType === 'partId' && component.linkData) out.push(component.linkData);
      for (const child of splitIds(component.children)) walk(child);
    };
    walk(componentId);
    return out;
  }

  render() {
    if (this.holding) {
      this.renderPending = true;
      return;
    }
    this.renderPending = false;
    const doc = this.doc;
    const selected = new Set(this.host.selectedPartIds());
    const targets = this.targets();
    this.renderToolbar(targets);

    const rows: HTMLElement[] = [];
    // numbered in document (creation) order, so a label stays put when the tree changes
    let partNumber = 0;
    const partNumbers = new Map([...doc.snapshot.parts.keys()].map((id) => [id, ++partNumber]));
    const walk = (ids: string[], depth: number) => {
      for (const id of ids) {
        const component = doc.snapshot.components.get(id);
        if (!component) continue;
        if (doc.isGroup(id)) {
          rows.push(this.groupRow(id, depth));
          if (isTrue(component.expanded ?? 'true')) walk(doc.childrenOf(id), depth + 1);
        } else {
          const partId = component.linkData;
          if (doc.part(partId)) rows.push(this.partRow(partId, id, depth, selected, partNumbers.get(partId) ?? 0));
          // a part's component may hold others (older documents)
          walk(doc.childrenOf(id), depth + 1);
        }
      }
    };
    walk(doc.childrenOf(''), 0);
    // parts outside the tree (should not happen; listed so they stay reachable)
    const listed = new Set(doc.snapshot.components.size ? [...doc.snapshot.components.values()].map((c) => c.linkData) : []);
    for (const partId of doc.snapshot.parts.keys())
      if (!listed.has(partId)) rows.push(this.partRow(partId, undefined, 0, selected, partNumbers.get(partId) ?? 0));
    if (!rows.length) rows.push(el('li', { className: 'parts-empty', textContent: 'No parts yet. Press A and click in the canvas to start one.' }));
    this.list.replaceChildren(...rows);
    this.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  private renderToolbar(targets: string[]) {
    const doc = this.doc;
    const single = targets.length === 1 ? targets[0] : undefined;
    const parentId = single !== undefined ? doc.parentOfComponent(single) : undefined;
    const siblings = parentId !== undefined ? doc.childrenOf(parentId) : [];
    const at = single ? siblings.indexOf(single) : -1;
    const previous = at > 0 ? siblings[at - 1] : undefined;
    const button = (text: string, title: string, enabled: boolean, action: () => void) => {
      const b = el('button', { type: 'button', textContent: text, title, disabled: !enabled });
      b.onclick = () => doc.edit(action);
      return b;
    };
    this.toolbar.replaceChildren(
      button('Group', 'Put the selected parts (or group) into a new group', targets.length > 0, () => {
        this.activeGroup = doc.groupComponents(targets);
      }),
      button('Ungroup', 'Replace the group with what it holds', !!single && doc.isGroup(single), () => {
        doc.ungroupComponent(single!);
        this.activeGroup = undefined;
      }),
      button('↑', 'Move up', at > 0, () => doc.moveComponentBy(single!, -1)),
      button('↓', 'Move down', at >= 0 && at < siblings.length - 1, () => doc.moveComponentBy(single!, 1)),
      button('→', 'Into the group above', !!previous && doc.isGroup(previous), () => doc.moveComponentTo(single!, previous!)),
      button('←', 'Out of its group', !!parentId, () => doc.moveComponentTo(single!, doc.parentOfComponent(parentId!) ?? '', parentId)),
    );
  }

  private groupRow(groupId: string, depth: number): HTMLElement {
    const doc = this.doc;
    const group = doc.snapshot.components.get(groupId)!;
    const expanded = isTrue(group.expanded ?? 'true');
    const active = this.activeGroup === groupId;
    const li = el('li', { className: `part-row group-row${active ? ' selected' : ''}` });
    li.setAttribute('role', 'treeitem');
    li.setAttribute('aria-expanded', String(expanded));
    const head = el('div', { className: 'part-head' });
    head.style.paddingLeft = `${6 + depth * 14}px`;
    head.onclick = (e) => {
      this.activeGroup = groupId;
      this.host.selectParts(this.partsUnder(groupId), e.shiftKey || e.metaKey || e.ctrlKey);
    };
    const caret = el('button', { type: 'button', className: 'icon caret', textContent: expanded ? '▾' : '▸', title: expanded ? 'Collapse' : 'Expand' });
    caret.onclick = (e) => {
      e.stopPropagation();
      // a view setting (saved with the document, as the desktop does), not an undo step
      doc.edit(() => doc.setComponentAttributes([groupId], { expanded: expanded ? 'false' : 'true' }));
    };
    const name = el('span', { className: 'part-name', textContent: group.name || 'Group', title: 'Double-click to rename' });
    name.ondblclick = (e) => {
      e.stopPropagation();
      const input = el('input', { type: 'text', value: group.name ?? '', className: 'rename', autocomplete: 'off' });
      const commit = () => {
        const value = input.value.trim();
        if (value && value !== group.name) doc.edit(() => doc.setComponentAttributes([groupId], { name: value }));
        else this.render();
      };
      input.onkeydown = (k) => {
        if (k.key === 'Enter') commit();
        if (k.key === 'Escape') this.render();
        k.stopPropagation();
      };
      input.onblur = commit;
      input.onclick = (c) => c.stopPropagation();
      name.replaceWith(input);
      input.focus();
      input.select();
    };
    head.append(caret, name, el('span', { className: 'part-meta', textContent: `${this.partsUnder(groupId).length} parts` }), combineBadge(group.combineMode));
    li.append(head);
    if (active) li.append(this.details(groupId, undefined));
    return li;
  }

  private partRow(partId: string, componentId: string | undefined, depth: number, selected: Set<string>, number: number): HTMLElement {
    const doc = this.doc;
    const part = doc.part(partId)!;
    const component = componentId ? doc.snapshot.components.get(componentId) : undefined;
    const isSelected = selected.has(partId) && !this.activeGroup;
    const li = el('li', { className: 'part-row' });
    li.setAttribute('role', 'treeitem');
    li.classList.toggle('selected', isSelected);
    li.classList.toggle('hidden-part', part.visible === 'false');

    const head = el('div', { className: 'part-head' });
    head.style.paddingLeft = `${6 + depth * 14}px`;
    head.onclick = (e) => {
      this.activeGroup = undefined;
      this.host.selectParts([partId], e.shiftKey || e.metaKey || e.ctrlKey);
    };

    const swatch = el('input', { type: 'color', className: 'swatch', title: 'Colour', value: componentColor(component?.color) });
    swatch.onclick = (e) => e.stopPropagation();
    swatch.oninput = () => {
      if (!componentId) return;
      // live while picking, one undo step per pick
      doc.beginGesture();
      doc.edit(() => doc.setComponentAttributes([componentId], { color: `#ff${swatch.value.slice(1)}` }));
    };
    swatch.onchange = () => doc.endGesture();

    const count = [...doc.snapshot.nodes.values()].filter((n) => n.partId === partId).length;
    const target = part.target && part.target !== 'Model' ? ` · ${ROLES.find(([k]) => k === part.target)?.[1] ?? part.target}` : '';
    const visible = part.visible !== 'false';
    const eye = iconButton(visible ? EYE : EYE_OFF, visible ? 'Hide (H)' : 'Show (H)', () =>
      doc.edit(() => doc.setPartAttributes([partId], { visible: visible ? 'false' : 'true' })),
    );
    const locked = isTrue(part.locked);
    const lock = iconButton(locked ? LOCK : UNLOCK, locked ? 'Unlock (L)' : 'Lock (L)', () =>
      doc.edit(() => doc.setPartAttributes([partId], { locked: locked ? 'false' : 'true' })),
    );
    lock.classList.toggle('on', locked);
    head.append(
      swatch,
      el('span', { className: 'part-name', textContent: part.name || component?.name || `Part ${number}` }),
      el('span', { className: 'part-meta', textContent: `${count}${isTrue(part.xMirrored) ? ' · mirrored' : ''}${target}` }),
      combineBadge(component?.combineMode),
      eye,
      lock,
    );
    li.append(head);
    if (isSelected) li.append(this.details(componentId, partId, selected.size === 1));
    return li;
  }

  /** Options of the active group or a selected part (shape options when it is the only one). */
  private details(componentId: string | undefined, partId: string | undefined, shape = false): HTMLElement {
    const doc = this.doc;
    const box = el('div', { className: 'part-details' });
    if (partId) {
      const part = doc.part(partId)!;
      const flags = el('div', { className: 'part-flags' });
      for (const flag of FLAGS) {
        const on = isTrue(part[flag.key]);
        const b = el('button', { type: 'button', className: `flag${on ? ' on' : ''}`, textContent: flag.label, title: flag.title });
        b.setAttribute('aria-pressed', String(on));
        b.onclick = () => doc.edit(() => doc.setPartAttributes([partId], { [flag.key]: on ? 'false' : 'true' }));
        flags.append(b);
      }
      box.append(flags);
    }
    if (componentId) {
      const component = doc.snapshot.components.get(componentId);
      const mode = el('select', { title: 'How this joins the rest of the model' });
      mode.append(...COMBINE_MODES.map(([value, label]) => new Option(label, value)));
      mode.value = component?.combineMode || 'Normal';
      mode.onchange = () => doc.edit(() => doc.setComponentAttributes([componentId], { combineMode: mode.value }));
      box.append(field('Combine', mode));
    }
    if (partId && shape) this.shapeFields(partId, box);
    return box;
  }

  /** Role, cut face, rotation and deform (the desktop's part options). */
  private shapeFields(partId: string, box: HTMLElement) {
    const doc = this.doc;
    const part = doc.part(partId)!;
    const target = part.target || 'Model';

    const role = el('select');
    role.append(...ROLES.map(([value, label]) => new Option(label, value)));
    role.value = target;
    role.onchange = () => doc.edit(() => doc.setPartAttributes([partId], { target: role.value === 'Model' ? undefined : role.value }));
    box.append(field('Role', role));
    if (target === 'CutFace') {
      box.append(el('p', { className: 'rig-hint', textContent: 'Its front profile is a cross-section other parts can use as their cut face.' }));
      return;
    }
    if (target !== 'Model' && target !== 'StitchingLine' && target !== 'StitchingLoop') return;

    // Cut face: a preset, or a cut-face part (by id)
    const cutFace = part.cutFace || 'Quad';
    const face = el('select');
    face.append(...Object.keys(CUT_FACES).map((name) => new Option(name, name)));
    let number = 0;
    for (const [id, p] of doc.snapshot.parts) {
      number++;
      if (p.target === 'CutFace') face.append(new Option(p.name || `Part ${number} (custom)`, id));
    }
    if (![...face.options].some((o) => o.value === cutFace)) face.append(new Option('(missing part)', cutFace));
    face.value = cutFace;
    face.onchange = () => doc.edit(() => doc.setPartAttributes([partId], { cutFace: face.value === 'Quad' ? undefined : face.value }));
    const preview = cutFacePreview(this.cutFacePoints(cutFace), Number(part.cutRotation ?? 0));
    box.append(field('Cut face', face, preview));

    box.append(
      this.slider(partId, 'Rotation', 'cutRotation', -1, 1, 0.01, 0),
      this.slider(partId, 'Thickness', 'deformThickness', 0, 2, 0.01, 1),
      this.slider(partId, 'Width', 'deformWidth', 0, 2, 0.01, 1),
    );
    const unified = el('input', { type: 'checkbox', checked: isTrue(part.deformUnified) });
    unified.onchange = () => doc.edit(() => doc.setPartAttributes([partId], { deformUnified: unified.checked ? 'true' : undefined }));
    box.append(el('label', { className: 'check-row', title: 'A deformed width or thickness uses the part’s largest radius at every node' }, unified, 'Unified deform'));
  }

  private release() {
    if (!this.holding) return;
    this.holding = false;
    if (this.renderPending) this.render();
  }

  /**
   * The cross-section of a cut face: a preset's points, or a cut-face part's front profile
   * (MeshGenerator::cutFaceStringToCutTemplate and cutFacePointsFromNodes: a ring is its
   * nodes; an open chain, from the end towards the lower left, is outlined by the radii).
   */
  private cutFacePoints(cutFace: string): [number, number][] {
    if (CUT_FACES[cutFace]) return CUT_FACES[cutFace];
    const doc = this.doc;
    const nodes = new Map(
      [...doc.snapshot.nodes.entries()]
        .filter(([, n]) => n.partId === cutFace)
        .map(([id, n]) => [id, { x: Number(n.x), y: -Number(n.y), r: Number(n.radius) }]),
    );
    if (nodes.size < 2) return CUT_FACES.Quad;
    const neighbours = (id: string) =>
      doc.edgesOf(id).map((e) => doc.neighborOf(e, id)!).filter((n) => nodes.has(n));
    const ends = [...nodes.keys()].filter((id) => neighbours(id).length === 1);
    const ring = ends.length === 0;
    // the end (or, for a ring, the node) nearest the direction (-1, -1) from the centre
    const candidates = ring ? [...nodes.keys()] : ends;
    const cx = candidates.reduce((s, id) => s + nodes.get(id)!.x, 0) / candidates.length;
    const cy = candidates.reduce((s, id) => s + nodes.get(id)!.y, 0) / candidates.length;
    const angle = (id: string) => {
      const n = nodes.get(id)!;
      const dx = n.x - cx, dy = n.y - cy, len = Math.hypot(dx, dy) || 1;
      return Math.acos(Math.max(-1, Math.min(1, (-dx - dy) / (Math.SQRT2 * len))));
    };
    const start = candidates.reduce((a, b) => (angle(b) < angle(a) ? b : a));
    const order: string[] = [];
    for (let at: string | undefined = start; at && !order.includes(at); ) {
      order.push(at);
      at = neighbours(at).find((n) => !order.includes(n));
    }
    const chain = order.map((id) => nodes.get(id)!);
    let points: [number, number][];
    if (ring) {
      if (chain.length < 3) return CUT_FACES.Quad;
      points = chain.map((n) => [n.x, n.y]);
    } else {
      const unit = (x: number, y: number): [number, number] => {
        const l = Math.hypot(x, y) || 1;
        return [x / l, y / l];
      };
      const edges = chain.slice(1).map((n, i) => unit(n.x - chain[i].x, n.y - chain[i].y));
      const directions = chain.map((_, i) =>
        i === 0 ? edges[0] : i === chain.length - 1 ? edges[edges.length - 1] : unit(edges[i - 1][0] + edges[i][0], edges[i - 1][1] + edges[i][1]),
      );
      // u = direction × z
      const up = chain.map((n, i): [number, number] => [n.x + directions[i][1] * n.r, n.y - directions[i][0] * n.r]);
      const down = chain.map((n, i): [number, number] => [n.x - directions[i][1] * n.r, n.y + directions[i][0] * n.r]);
      points = [...up, ...down.reverse()];
    }
    // normalizeCutFacePoints: centred, fitted to the unit circle
    const mx = points.reduce((s, p) => s + p[0], 0) / points.length;
    const my = points.reduce((s, p) => s + p[1], 0) / points.length;
    const r = Math.max(...points.map((p) => Math.hypot(p[0] - mx, p[1] - my))) || 1;
    return points.map(([x, y]) => [(x - mx) / r, (y - my) / r]);
  }

  private slider(partId: string, label: string, key: string, min: number, max: number, step: number, fallback: number): HTMLElement {
    const doc = this.doc;
    const value = Number(doc.part(partId)![key] ?? fallback);
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
    const readout = el('output', { textContent: value.toFixed(2) });
    const apply = () => {
      readout.textContent = Number(input.value).toFixed(2);
      // live while dragging, one undo step per drag
      doc.beginGesture();
      doc.edit(() => doc.setPartAttributes([partId], { [key]: Number(input.value) === fallback ? undefined : formatNumber(Number(input.value)) }));
    };
    input.oninput = apply;
    input.onpointerdown = () => (this.holding = true);
    input.onchange = () => {
      doc.endGesture();
      this.release();
    };
    input.onpointerup = () => this.release();
    input.ondblclick = () => {
      input.value = String(fallback);
      apply();
      doc.endGesture();
    };
    return el('label', { className: 'anim-param', title: `${label} (double-click to reset)` }, el('span', { textContent: label }), input, readout);
  }
}

function field(label: string, ...controls: Node[]): HTMLElement {
  return el('div', { className: 'rig-row' }, el('label', { textContent: label }), ...controls);
}

function combineBadge(mode: string | undefined): HTMLElement {
  const entry = COMBINE_MODES.find(([value]) => value === mode);
  return el('span', { className: 'combine-badge', textContent: entry?.[2] ?? '', title: entry && entry[2] ? entry[1] : '' });
}

function cutFacePreview(points: [number, number][], rotation: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '-1.5 -1.5 3 3');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '28');
  svg.setAttribute('class', 'cut-face-preview');
  const polygon = document.createElementNS(SVG_NS, 'polygon');
  // y up in the cut face; the rotation slider spans ±180°
  polygon.setAttribute('points', points.map(([x, y]) => `${x},${-y}`).join(' '));
  polygon.setAttribute('transform', `rotate(${-rotation * 180})`);
  svg.append(polygon);
  return svg;
}

function iconButton(svg: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'icon';
  b.title = title;
  b.setAttribute('aria-label', title);
  b.innerHTML = svg; // static markup from this module
  b.onclick = (e) => {
    e.stopPropagation();
    onClick();
  };
  return b;
}

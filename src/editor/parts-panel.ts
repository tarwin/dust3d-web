// The component tree (the desktop's parts panel): groups and parts with their thumbnails,
// colour, visibility and lock; group, ungroup and reorder. As a list (the whole tree) or,
// as on the desktop, a grid of one group's contents (double-click a group to open it).

import type { EditorDocument } from '../document/document.ts';
import { isTrue, splitIds } from '../document/snapshot.ts';
import { COMBINE_MODES, cutFacePoints, type OptionsTarget, PartOptions, ROLES } from './part-options.ts';
import { drawCutFace, type Thumbnails } from './thumbnails.ts';

export interface PartsPanelHost {
  selectedPartIds(): string[];
  setStatus(text: string, error?: boolean): void;
  /** Select these parts' nodes (added to the selection when additive). */
  selectParts(partIds: string[], additive: boolean): void;
}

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
  private options: PartOptions;
  private thumbnails: Thumbnails;
  private view: 'list' | 'grid' = localStorage.getItem('dust3d.partsView') === 'grid' ? 'grid' : 'list';
  /** The group the grid shows ('' for the top level). */
  private listing = '';
  private lastSelection = '';

  constructor(container: HTMLElement, optionsContainer: HTMLElement, doc: EditorDocument, host: PartsPanelHost, thumbnails: Thumbnails) {
    this.doc = doc;
    this.host = host;
    this.thumbnails = thumbnails;
    this.options = new PartOptions(optionsContainer, doc, host);
    this.list.setAttribute('aria-label', 'Parts');
    this.list.setAttribute('role', 'tree');
    container.append(this.toolbar, this.list);
  }

  setDocument(doc: EditorDocument) {
    this.doc = doc;
    this.options.setDocument(doc);
    this.activeGroup = undefined;
    this.listing = '';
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
    const seen = new Set<string>(); // a malformed file's children may form a cycle
    const walk = (id: string) => {
      const component = doc.snapshot.components.get(id);
      if (!component || seen.has(id)) return;
      seen.add(id);
      if (component.linkDataType === 'partId' && component.linkData) out.push(component.linkData);
      for (const child of splitIds(component.children)) walk(child);
    };
    walk(componentId);
    return out;
  }

  /** Redraws the thumbnails in place (new ones arrived). */
  refreshThumbnails() {
    for (const canvas of this.list.querySelectorAll<HTMLCanvasElement>('canvas.thumb')) this.drawThumb(canvas);
  }

  render() {
    const doc = this.doc;
    const selected = new Set(this.host.selectedPartIds());
    const targets = this.targets();
    this.renderToolbar(targets);
    this.list.classList.toggle('grid', this.view === 'grid');
    let partNumber = 0;
    const partNumbers = new Map([...doc.snapshot.parts.keys()].map((id) => [id, ++partNumber]));
    if (this.view === 'grid') this.renderGrid(selected, partNumbers);
    else this.renderList(selected, partNumbers);
    this.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
    this.options.render(this.optionsTarget(targets, selected, partNumbers));
  }

  private renderList(selected: Set<string>, partNumbers: Map<string, number>) {
    const doc = this.doc;
    const rows: HTMLElement[] = [];
    const seen = new Set<string>(); // a malformed file's children may form a cycle
    const walk = (ids: string[], depth: number) => {
      for (const id of ids) {
        const component = doc.snapshot.components.get(id);
        if (!component || seen.has(id)) continue;
        seen.add(id);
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
    if (!rows.length) rows.push(el('li', { className: 'parts-empty', textContent: EMPTY }));
    this.list.replaceChildren(...rows);
  }

  /** The desktop's grid: the listed group's contents as tiles. */
  private renderGrid(selected: Set<string>, partNumbers: Map<string, number>) {
    const doc = this.doc;
    if (this.listing && !doc.snapshot.components.has(this.listing)) this.listing = '';
    // A part picked elsewhere (the canvas) opens its group, as on the desktop.
    const selectionKey = [...selected].sort().join();
    if (selectionKey !== this.lastSelection && selected.size === 1 && !this.activeGroup) {
      const componentId = doc.componentOfPart([...selected][0]);
      const parent = componentId ? doc.parentOfComponent(componentId) : undefined;
      if (parent !== undefined) this.listing = parent;
    }
    this.lastSelection = selectionKey;

    const items: HTMLElement[] = [];
    if (this.listing) {
      // where the grid is: the groups above, each a way back up
      const trail: string[] = [];
      for (let id: string | undefined = this.listing; id; id = doc.parentOfComponent(id)) {
        if (trail.includes(id)) break; // a cycle in a malformed file
        trail.unshift(id);
      }
      const crumbs = el('li', { className: 'grid-trail' });
      const crumb = (label: string, id: string) => {
        const b = el('button', { type: 'button', className: 'crumb', textContent: label, title: id ? 'Open this group' : 'The top level' });
        b.onclick = () => {
          this.listing = id;
          this.render();
        };
        return b;
      };
      crumbs.append(crumb('All', ''));
      for (const id of trail) crumbs.append(' › ', crumb(doc.snapshot.components.get(id)?.name || 'Group', id));
      items.push(crumbs);
    }
    for (const id of doc.childrenOf(this.listing)) {
      const component = doc.snapshot.components.get(id);
      if (!component) continue;
      if (doc.isGroup(id)) items.push(this.groupTile(id));
      else if (doc.part(component.linkData)) items.push(this.partTile(component.linkData, id, selected, partNumbers.get(component.linkData) ?? 0));
    }
    if (!this.listing) {
      const listed = new Set([...doc.snapshot.components.values()].map((c) => c.linkData));
      for (const partId of doc.snapshot.parts.keys())
        if (!listed.has(partId)) items.push(this.partTile(partId, undefined, selected, partNumbers.get(partId) ?? 0));
    }
    if (!items.length) items.push(el('li', { className: 'parts-empty', textContent: EMPTY }));
    this.list.replaceChildren(...items);
  }

  private groupTile(groupId: string): HTMLElement {
    const group = this.doc.snapshot.components.get(groupId)!;
    const li = el('li', { className: `part-tile group-tile${this.activeGroup === groupId ? ' selected' : ''}`, title: 'Double-click to open' });
    li.onclick = (e) => {
      this.activeGroup = groupId;
      this.host.selectParts(this.partsUnder(groupId), e.shiftKey || e.metaKey || e.ctrlKey);
    };
    li.ondblclick = () => {
      this.listing = groupId;
      this.render();
    };
    li.append(this.thumb(groupId, undefined, 64), el('span', { className: 'tile-name', textContent: group.name || 'Group' }), el('span', { className: 'tile-badge', textContent: String(this.partsUnder(groupId).length), title: 'Parts in the group' }));
    return li;
  }

  private partTile(partId: string, componentId: string | undefined, selected: Set<string>, number: number): HTMLElement {
    const doc = this.doc;
    const part = doc.part(partId)!;
    const component = componentId ? doc.snapshot.components.get(componentId) : undefined;
    const li = el('li', { className: 'part-tile' });
    li.classList.toggle('selected', selected.has(partId) && !this.activeGroup);
    li.classList.toggle('hidden-part', part.visible === 'false');
    li.classList.toggle('disabled-part', isTrue(part.disabled));
    const role = part.target && part.target !== 'Model' ? (ROLES.find(([k]) => k === part.target)?.[1] ?? part.target) : '';
    li.title = [part.name || component?.name || `Part ${number}`, role, isTrue(part.xMirrored) ? 'mirrored' : '', part.visible === 'false' ? 'hidden' : '', isTrue(part.locked) ? 'locked' : ''].filter(Boolean).join(' · ');
    li.onclick = (e) => {
      this.activeGroup = undefined;
      this.host.selectParts([partId], e.shiftKey || e.metaKey || e.ctrlKey);
    };
    const badges = el('span', { className: 'tile-flags' });
    if (part.visible === 'false') badges.insertAdjacentHTML('beforeend', EYE_OFF);
    if (isTrue(part.locked)) badges.insertAdjacentHTML('beforeend', LOCK);
    li.append(this.thumb(componentId, partId, 64), el('span', { className: 'tile-name', textContent: part.name || component?.name || `Part ${number}` }), badges);
    if (role) li.append(el('span', { className: 'tile-role', textContent: role }));
    return li;
  }

  /** A thumbnail canvas (drawn now, and again by refreshThumbnails). */
  private thumb(componentId: string | undefined, partId: string | undefined, size: number): HTMLCanvasElement {
    const canvas = el('canvas', { className: 'thumb' });
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = canvas.height = Math.round(size * scale);
    canvas.style.width = canvas.style.height = `${size}px`;
    if (componentId) canvas.dataset.component = componentId;
    if (partId) canvas.dataset.part = partId;
    this.drawThumb(canvas);
    return canvas;
  }

  private drawThumb(canvas: HTMLCanvasElement) {
    const { component, part } = canvas.dataset;
    const attrs = part ? this.doc.part(part) : undefined;
    let drawn = false;
    if (attrs?.target === 'CutFace') {
      drawCutFace(canvas, cutFacePoints(this.doc, part!));
      drawn = true;
    } else if (component) drawn = this.thumbnails.draw(component, canvas);
    else canvas.getContext('2d')!.clearRect(0, 0, canvas.width, canvas.height);
    canvas.classList.toggle('empty', !drawn);
  }

  private setView(view: 'list' | 'grid') {
    this.view = view;
    localStorage.setItem('dust3d.partsView', view);
    for (const b of this.viewSwitch.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
    this.render();
  }

  /** The active group, or the one selected part. */
  private optionsTarget(targets: string[], selected: Set<string>, numbers: Map<string, number>): OptionsTarget | undefined {
    const doc = this.doc;
    if (this.activeGroup && targets[0] === this.activeGroup) {
      return { componentId: this.activeGroup, label: doc.snapshot.components.get(this.activeGroup)?.name || 'Group' };
    }
    if (selected.size !== 1) return undefined;
    const partId = [...selected][0];
    const part = doc.part(partId);
    if (!part) return undefined;
    const componentId = doc.componentOfPart(partId);
    const component = componentId ? doc.snapshot.components.get(componentId) : undefined;
    return { partId, componentId, label: part.name || component?.name || `Part ${numbers.get(partId) ?? ''}` };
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

  /** List / grid switch, for the panel's heading. */
  readonly viewSwitch: HTMLElement = this.viewToggle();

  private viewToggle(): HTMLElement {
    const box = el('span', { className: 'view-toggle segmented' });
    for (const [view, label, title] of [
      ['list', '☰', 'The whole tree as a list'],
      ['grid', '▦', 'Thumbnails of one group at a time, as on the desktop (double-click a group to open it)'],
    ] as const) {
      const b = el('button', { type: 'button', textContent: label, title });
      b.setAttribute('aria-pressed', String(this.view === view));
      b.dataset.view = view;
      b.onclick = () => this.setView(view);
      box.append(b);
    }
    return box;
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
    head.append(caret, this.thumb(groupId, undefined, 24), name, el('span', { className: 'part-meta', textContent: `${this.partsUnder(groupId).length} parts` }), combineBadge(group.combineMode));
    li.append(head);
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
      this.thumb(componentId, partId, 24),
      swatch,
      el('span', { className: 'part-name', textContent: part.name || component?.name || `Part ${number}` }),
      el('span', { className: 'part-meta', textContent: `${count}${isTrue(part.xMirrored) ? ' · mirrored' : ''}${target}` }),
      combineBadge(component?.combineMode),
      eye,
      lock,
    );
    li.append(head);
    return li;
  }


}

const EMPTY = 'No parts yet. Press A and click in the canvas to start one.';

function combineBadge(mode: string | undefined): HTMLElement {
  const entry = COMBINE_MODES.find(([value]) => value === mode);
  return el('span', { className: 'combine-badge', textContent: entry?.[2] ?? '', title: entry && entry[2] ? entry[1] : '' });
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

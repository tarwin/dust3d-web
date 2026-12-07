// Rig and animation panel (the desktop's bone and animation panels): the document's rig
// type, the bone the selected edges belong to, and its animations with their
// parameters (the ranges the desktop's sliders offer).

import type { EditorDocument } from '../document/document.ts';
import { formatNumber, isTrue } from '../document/snapshot.ts';
import type { AnimationTypeInfo, RigData } from '../engine/protocol.ts';
import { type RigTemplate, rigTemplates } from '../rig-templates.ts';
import { MiniView, skinnedObjects, templateObjects } from './bone-views.ts';

export interface RigPanelHost {
  /** Edges selected in the skeleton editor. */
  selectedEdges(): Iterable<string>;
  /** The animation to preview changed (undefined: rest pose). */
  onPreview(animationId: string | undefined): void;
  /** Export the model with this one animation. */
  exportAnimation(animationId: string): void;
  /** Select these edges in the skeleton editor (and nothing else). */
  selectEdges(edgeIds: string[]): void;
  /** The rigged mesh showing, if the model is rigged: positions per triangle corner. */
  riggedMesh(): { positions: Float32Array; rig: RigData } | undefined;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
}

/** A name for a new animation of `type`: "BirdWalk" → "walk", made unique. */
function animationName(type: string, rig: string, taken: Set<string>): string {
  const base = (type.startsWith(rig) ? type.slice(rig.length) : type).replace(/^./, (c) => c.toLowerCase()) || 'animation';
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  return name;
}

export class RigPanel {
  private container: HTMLElement;
  private doc: EditorDocument;
  private host: RigPanelHost;
  private types: Record<string, AnimationTypeInfo> = {};
  /** The animation being previewed (and edited). */
  previewing?: string;
  /** The bone picked in the tree (the desktop's bone list), for assigning edges. */
  private selectedBone?: string;
  private lastEdgeSelection = '';
  private templateView = new MiniView('bone-view');
  private skinnedView = new MiniView('bone-view');
  private shownTemplate = '';
  private shownSkin?: { rig: RigData; bone?: string };
  /** The last rigged mesh, kept while an edit is re-rigged (as the desktop does). */
  private rigged?: { positions: Float32Array; rig: RigData };
  private menu?: HTMLElement;

  constructor(container: HTMLElement, doc: EditorDocument, host: RigPanelHost) {
    this.container = container;
    this.doc = doc;
    this.host = host;
    this.render();
  }

  setAnimationTypes(types: Record<string, AnimationTypeInfo>) {
    this.types = types;
    this.render();
  }

  setDocument(doc: EditorDocument) {
    this.doc = doc;
    this.rigged = undefined;
    this.selectedBone = undefined;
    this.preview(undefined);
  }

  get rigType(): string {
    return this.doc.snapshot.canvas.rigType || 'None';
  }

  preview(animationId: string | undefined) {
    if (animationId && !this.doc.snapshot.animations.has(animationId)) animationId = undefined;
    this.previewing = animationId;
    this.host.onPreview(animationId);
    this.render();
  }

  /** Re-render after a document change (keeps the preview if its animation still exists). */
  documentChanged() {
    if (this.previewing && !this.doc.snapshot.animations.has(this.previewing)) this.preview(undefined);
    else this.render();
  }

  render() {
    const doc = this.doc;
    const rigType = this.rigType;
    const template = rigTemplates.get(rigType);
    const children: Node[] = []; // the tab says Rig

    // Rig type
    const typeSelect = el('select', { title: 'The skeleton the model is rigged with' });
    typeSelect.append(new Option('None', 'None'), ...[...rigTemplates.keys()].map((t) => new Option(t, t)));
    typeSelect.value = rigType;
    typeSelect.onchange = () =>
      doc.edit(() => doc.setCanvasAttributes({ rigType: typeSelect.value === 'None' ? undefined : typeSelect.value }));
    const rigRow = el('div', { className: 'rig-row' }, el('label', { textContent: 'Type' }), typeSelect);
    children.push(rigRow);
    if (template) children.push(el('p', { className: 'rig-hint', textContent: template.description }));
    if (rigType === 'Biped') {
      const eyelids = el('input', { type: 'checkbox', checked: isTrue(doc.snapshot.canvas.headHasEyelids) });
      eyelids.onchange = () => doc.edit(() => doc.setCanvasAttributes({ headHasEyelids: eyelids.checked ? 'true' : undefined }));
      children.push(el('label', { className: 'toggle rig-row' }, eyelids, ' Head has eyelids'));
    }

    if (template) children.push(...this.bones(template));

    // Animations
    children.push(el('h2', { textContent: 'Animations' }));
    const list = el('ul', { className: 'anim-list' });
    for (const [id, animation] of doc.snapshot.animations) {
      const playing = id === this.previewing;
      const play = el('button', { className: `icon${playing ? ' on' : ''}`, title: playing ? 'Stop' : 'Play', textContent: playing ? '■' : '▶' });
      play.onclick = () => this.preview(playing ? undefined : id);
      const save = el('button', { className: 'icon', title: 'Export the model with only this animation (.glb)', textContent: '⤓' });
      save.onclick = () => this.host.exportAnimation(id);
      const remove = el('button', { className: 'icon', title: 'Delete animation', textContent: '×' });
      remove.onclick = () => doc.edit(() => doc.removeAnimation(id));
      const row = el(
        'li',
        { className: `anim-row${playing ? ' selected' : ''}` },
        play,
        el('span', { className: 'part-name', textContent: animation.name || '(unnamed)' }),
        el('span', { className: 'part-meta', textContent: animation.type }),
        save,
        remove,
      );
      row.ondblclick = () => this.preview(id);
      list.append(row);
      if (playing) list.append(this.editor(id));
    }
    if (!doc.snapshot.animations.size) list.append(el('li', { className: 'parts-empty', textContent: 'No animations' }));
    children.push(list);

    // Add
    const offered = Object.entries(this.types).filter(([, info]) => !info.alias && info.rig.toLowerCase() === rigType.toLowerCase());
    if (offered.length) {
      const addType = el('select');
      addType.append(...offered.map(([type]) => new Option(type.startsWith(rigType) ? type.slice(rigType.length) : type, type)));
      const add = el('button', { textContent: 'Add' });
      add.onclick = () => {
        const type = addType.value;
        const info = this.types[type];
        const taken = new Set([...doc.snapshot.animations.values()].map((a) => a.name));
        const attrs: Record<string, string> = {
          durationSeconds: formatNumber(info.duration),
          frameCount: formatNumber(info.samples),
        };
        for (const p of info.parameters) attrs[p.name] = formatNumber(p.default);
        let id = '';
        doc.edit(() => (id = doc.addAnimation(type, animationName(type, rigType, taken), attrs)));
        this.preview(id);
      };
      children.push(el('div', { className: 'rig-row' }, addType, add));
    } else if (rigType === 'None') {
      children.push(el('p', { className: 'rig-hint', textContent: 'Choose a rig type to animate the model.' }));
    }

    this.container.replaceChildren(...children);
  }

  /** A rigged mesh arrived: refresh the Skinned preview. */
  meshChanged() {
    const rigged = this.host.riggedMesh();
    if (!rigged) return;
    this.rigged = rigged;
    this.render();
  }

  /** Assigns the selected edges to the bone picked in the tree (Enter); false if it could not. */
  assignSelectedEdges(): boolean {
    const doc = this.doc;
    const edges = [...this.host.selectedEdges()].filter((id) => doc.snapshot.edges.has(id));
    if (!this.selectedBone || !edges.length || !rigTemplates.has(this.rigType)) return false;
    doc.edit(() => doc.setEdgeAttributes(edges, { boneName: this.selectedBone }));
    return true;
  }

  /** The desktop's bone panel: bone tree, assignment, Template and Skinned previews. */
  private bones(template: RigTemplate): HTMLElement[] {
    const doc = this.doc;
    if (this.selectedBone && !template.bones.some((b) => b.name === this.selectedBone)) this.selectedBone = undefined;
    const edges = [...this.host.selectedEdges()].filter((id) => doc.snapshot.edges.has(id));
    // edges picked on the canvas that all belong to one bone pick that bone
    const edgeKey = edges.join();
    if (edgeKey !== this.lastEdgeSelection) {
      const names = new Set(edges.map((id) => doc.snapshot.edges.get(id)!.boneName ?? ''));
      if (names.size === 1 && [...names][0]) this.selectedBone = [...names][0];
      this.lastEdgeSelection = edgeKey;
    }

    // edges per bone; cut faces are profiles, not limbs
    const counts = new Map<string, number>();
    let total = 0;
    let assigned = 0;
    const unassigned: string[] = [];
    for (const [id, edge] of doc.snapshot.edges) {
      if (doc.part(edge.partId)?.target === 'CutFace') continue;
      total++;
      if (edge.boneName) {
        assigned++;
        counts.set(edge.boneName, (counts.get(edge.boneName) ?? 0) + 1);
      } else unassigned.push(id);
    }

    const depth = new Map<string, number>();
    for (const b of template.bones) depth.set(b.name, b.parent ? (depth.get(b.parent) ?? 0) + 1 : 0);
    const tree = el('ul', { className: 'bone-tree' });
    tree.setAttribute('role', 'listbox');
    tree.setAttribute('aria-label', 'Bones');
    for (const bone of template.bones) {
      const count = counts.get(bone.name) ?? 0;
      const li = el(
        'li',
        { className: `bone-row${count ? '' : ' none'}${bone.name === this.selectedBone ? ' selected' : ''}`, title: 'Right-click to clear assignments' },
        el('span', { className: 'bone-name', textContent: bone.name }),
        el('span', { className: 'bone-count', textContent: count ? `(${count})` : '(none)' }),
      );
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(bone.name === this.selectedBone));
      li.style.paddingLeft = `${6 + (depth.get(bone.name) ?? 0) * 12}px`;
      li.onclick = () => {
        this.selectedBone = bone.name;
        this.render();
      };
      li.ondblclick = () => this.selectBoneEdges(bone.name);
      li.oncontextmenu = (e) => {
        e.preventDefault();
        this.selectedBone = bone.name;
        this.render();
        this.showMenu(e.clientX, e.clientY, [
          ['Clear assignments', () => this.clearBones([bone.name])],
          ['Clear chain assignments', () => this.clearBones(chainOf(template, bone.name))],
        ]);
      };
      tree.append(li);
    }

    const out: HTMLElement[] = [tree];
    if (assigned < total) {
      const bar = el('button', {
        type: 'button',
        className: 'assign-progress',
        title: `${assigned}/${total} edges assigned. Click to select the unassigned edges.`,
      });
      bar.append(el('span', { className: 'assign-progress-fill' }));
      (bar.firstChild as HTMLElement).style.width = `${total ? (100 * assigned) / total : 0}%`;
      bar.onclick = () => this.host.selectEdges(unassigned);
      out.push(el('div', { className: 'assign-progress-row' }, bar, el('span', { className: 'part-meta', textContent: `${assigned}/${total}` })));
    }
    const assign = el('button', {
      type: 'button',
      textContent: 'Assign selected edges (Enter)',
      title: 'Assign the edges selected on the canvas to the bone picked above',
      disabled: !this.selectedBone || !edges.length,
    });
    assign.onclick = () => this.assignSelectedEdges();
    const select = el('button', {
      type: 'button',
      textContent: 'Select bone edges',
      title: 'Select every edge assigned to the bone picked above (or double-click it)',
      disabled: !this.selectedBone,
    });
    select.onclick = () => this.selectedBone && this.selectBoneEdges(this.selectedBone);
    out.push(el('div', { className: 'bone-buttons' }, assign, select));

    // previews, rebuilt only when what they show changes
    const templateKey = `${template.type}|${this.selectedBone ?? ''}`;
    if (templateKey !== this.shownTemplate) {
      this.templateView.show(templateObjects(template, this.selectedBone));
      this.shownTemplate = templateKey;
    }
    out.push(el('h3', { className: 'bone-view-title', textContent: 'Template' }), this.templateView.element);
    out.push(el('h3', { className: 'bone-view-title', textContent: 'Skinned' }));
    const rigged = this.rigged;
    if (rigged) {
      if (this.shownSkin?.rig !== rigged.rig || this.shownSkin.bone !== this.selectedBone) {
        this.skinnedView.show(skinnedObjects(rigged.positions, rigged.rig, this.selectedBone));
        this.shownSkin = { rig: rigged.rig, bone: this.selectedBone };
      }
      out.push(this.skinnedView.element);
      out.push(el('p', { className: 'rig-hint', textContent: 'Red: moved fully by the picked bone; blue: partly; grey: not at all.' }));
    } else {
      out.push(el('p', { className: 'rig-hint', textContent: 'Shown once the model is rigged: assign bones to edges (Texture or an animation rigs it).' }));
    }
    return out;
  }

  private selectBoneEdges(bone: string) {
    this.host.selectEdges([...this.doc.snapshot.edges].filter(([, e]) => e.boneName === bone).map(([id]) => id));
  }

  private clearBones(names: string[]) {
    const doc = this.doc;
    const set = new Set(names);
    const edges = [...doc.snapshot.edges].filter(([, e]) => e.boneName && set.has(e.boneName)).map(([id]) => id);
    if (edges.length) doc.edit(() => doc.setEdgeAttributes(edges, { boneName: undefined }));
  }

  private showMenu(x: number, y: number, items: [string, () => void][]) {
    this.menu?.remove();
    const menu = el('div', { className: 'context-menu' });
    menu.setAttribute('role', 'menu');
    for (const [label, action] of items) {
      const b = el('button', { type: 'button', textContent: label });
      b.setAttribute('role', 'menuitem');
      b.onclick = () => {
        menu.remove();
        action();
      };
      menu.append(b);
    }
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    document.body.append(menu);
    this.menu = menu;
    const close = (e: Event) => {
      if (menu.contains(e.target as Node)) return;
      menu.remove();
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
  }

  /** Name, timing and parameters of an animation. */
  private editor(id: string): HTMLElement {
    const doc = this.doc;
    const animation = doc.snapshot.animations.get(id)!;
    const info = this.types[animation.type];
    const box = el('li', { className: 'anim-editor' });
    const set = (attrs: Record<string, string>) => doc.edit(() => doc.setAnimationAttributes(id, attrs));

    const name = el('input', { type: 'text', value: animation.name ?? '', autocomplete: 'off', spellcheck: false });
    // not a credential field: keep password managers out of it
    for (const attribute of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) name.setAttribute(attribute, 'true');
    name.onchange = () => set({ name: name.value.trim() || animation.name });
    box.append(el('label', { className: 'anim-param' }, el('span', { textContent: 'Name' }), name));

    const slider = (label: string, key: string, min: number, max: number, step: number, fallback: number) => {
      const value = Number(animation[key] ?? fallback);
      const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
      const readout = el('output', { textContent: formatValue(value, step) });
      input.oninput = () => (readout.textContent = formatValue(Number(input.value), step));
      input.onchange = () => set({ [key]: formatNumber(Number(input.value)) });
      box.append(el('label', { className: 'anim-param', title: label }, el('span', { textContent: shortLabel(label) }), input, readout));
    };
    slider('Duration (seconds)', 'durationSeconds', 0.1, 20, 0.1, info?.duration ?? 3);
    slider('Frames', 'frameCount', 2, 600, 1, info?.samples ?? 90);
    for (const p of info?.parameters ?? []) slider(p.label, p.name, p.min, p.max, p.step, p.default);
    if (!info) box.append(el('p', { className: 'rig-hint', textContent: `Unknown animation type ${animation.type}` }));
    return box;
  }
}

/** A bone and every bone below it. */
function chainOf(template: RigTemplate, name: string): string[] {
  const out = [name];
  for (const b of template.bones) if (out.includes(b.parent)) out.push(b.name);
  return out;
}

function formatValue(v: number, step: number) {
  return step >= 1 ? String(Math.round(v)) : v.toFixed(2);
}

/** "Fall Direction (-1 Back, 0 Side, 1 Front)" → "Fall Direction" (the full text is the tooltip). */
function shortLabel(label: string) {
  const at = label.indexOf(' (');
  return at > 0 && label.endsWith(')') ? label.slice(0, at) : label;
}


// Rig and animation panel (the desktop's bone and animation panels): the document's rig
// type, the bone the selected edges belong to, and its animations with their
// parameters (the ranges the desktop's sliders offer).

import type { EditorDocument } from '../document/document.ts';
import { formatNumber, isTrue } from '../document/snapshot.ts';
import type { AnimationTypeInfo } from '../engine/protocol.ts';
import { rigTemplates } from '../rig-templates.ts';

export interface RigPanelHost {
  /** Edges selected in the skeleton editor. */
  selectedEdges(): Iterable<string>;
  /** The animation to preview changed (undefined: rest pose). */
  onPreview(animationId: string | undefined): void;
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
    const children: Node[] = [el('h2', { textContent: 'Rig' })];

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

    // Bone of the selected edges
    const edges = [...this.host.selectedEdges()].filter((id) => doc.snapshot.edges.has(id));
    if (template && edges.length) {
      const names = new Set(edges.map((id) => doc.snapshot.edges.get(id)!.boneName ?? ''));
      const boneSelect = el('select');
      boneSelect.append(new Option('(none)', ''), ...template.bones.map((b) => new Option(b.name, b.name)));
      if (names.size > 1) boneSelect.prepend(new Option('(mixed)', '\u0000'));
      boneSelect.value = names.size > 1 ? '\u0000' : [...names][0];
      boneSelect.onchange = () => {
        if (boneSelect.value === '\u0000') return;
        doc.edit(() => doc.setEdgeAttributes(edges, { boneName: boneSelect.value || undefined }));
      };
      children.push(
        el('div', { className: 'rig-row' }, el('label', { textContent: edges.length > 1 ? `Bone (${edges.length} edges)` : 'Bone' }), boneSelect),
      );
    } else if (template) {
      const assigned = new Set([...doc.snapshot.edges.values()].map((e) => e.boneName).filter(Boolean));
      children.push(
        el('p', {
          className: 'rig-hint',
          textContent: `${assigned.size} of ${template.bones.length} bones assigned. Select edges to assign a bone.`,
        }),
      );
    }

    // Animations
    children.push(el('h2', { textContent: 'Animations' }));
    const list = el('ul', { className: 'anim-list' });
    for (const [id, animation] of doc.snapshot.animations) {
      const playing = id === this.previewing;
      const play = el('button', { className: `icon${playing ? ' on' : ''}`, title: playing ? 'Stop' : 'Play', textContent: playing ? '■' : '▶' });
      play.onclick = () => this.preview(playing ? undefined : id);
      const remove = el('button', { className: 'icon', title: 'Delete animation', textContent: '×' });
      remove.onclick = () => doc.edit(() => doc.removeAnimation(id));
      const row = el(
        'li',
        { className: `anim-row${playing ? ' selected' : ''}` },
        play,
        el('span', { className: 'part-name', textContent: animation.name || '(unnamed)' }),
        el('span', { className: 'part-meta', textContent: animation.type }),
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

function formatValue(v: number, step: number) {
  return step >= 1 ? String(Math.round(v)) : v.toFixed(2);
}

/** "Fall Direction (-1 Back, 0 Side, 1 Front)" → "Fall Direction" (the full text is the tooltip). */
function shortLabel(label: string) {
  const at = label.indexOf(' (');
  return at > 0 && label.endsWith(')') ? label.slice(0, at) : label;
}


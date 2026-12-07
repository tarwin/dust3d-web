// The options of the selected part or group: the desktop's component property widget
// (application/sources/component_property_widget.cc), with its sections, ranges and
// defaults, shown for the roles the desktop shows them for.
//
// Every setting is an attribute of the part or of its component. A value equal to the
// core's default is removed rather than written; double-clicking a slider resets it.

import humanHeadUrl from '../../vendor/dust3d/application/resources/human_head.glb?url';
import type { Attrs } from '../document/snapshot.ts';
import { formatNumber, isTrue, splitIds } from '../document/snapshot.ts';
import type { EditorDocument } from '../document/document.ts';
import { imageToPng, pickFile } from '../files.ts';

// dust3d/base/part_target.h, in the desktop's order
export const ROLES: [string, string][] = [
  ['Model', 'Model'],
  ['CutFace', 'Cut face'],
  ['StitchingLine', 'Stitching line'],
  ['StitchingLoop', 'Stitching loop'],
  ['ImportedModel', 'Imported model'],
  ['Paint', 'Paint'],
  ['Hair', 'Hair'],
];

// dust3d/base/combine_mode.h: value, label, badge
export const COMBINE_MODES: [string, string, string][] = [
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

type Scope = 'part' | 'component';

interface SliderSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  def: number;
  scope: Scope;
  step?: number;
  int?: boolean;
  tip?: string;
}

interface FlagSpec {
  key: string;
  label: string;
  tip: string;
  /** on when the attribute is missing (stored as "false" when off) */
  defaultOn?: boolean;
}

const FLAG = {
  mirror: { key: 'xMirrored', label: 'Mirror X', tip: 'Mirror across the front origin (M)' },
  subdiv: { key: 'subdived', label: 'Subdivide', tip: 'Smooth the part by subdivision (B)' },
  round: { key: 'rounded', label: 'Round ends', tip: 'Round the end caps (U)' },
  chamfer: { key: 'chamfered', label: 'Chamfer', tip: 'Bevel the cross-section edges (C)' },
  hard: { key: 'hard', label: 'Hard edges', tip: 'Join other parts with a crisp boolean edge instead of a smooth blend (machines, props)' },
  rings: { key: 'interpolated', label: 'Extra rings', tip: 'Add rings along long edges so the part bends smoothly; turn off for rigid, low-poly parts', defaultOn: true },
  disabled: { key: 'disabled', label: 'Disabled', tip: 'Keep the part out of the mesh (J)' },
} satisfies Record<string, FlagSpec>;

const WRAP_SETTINGS: { key: string; label: string; max: number; skin: number; cloth: number; clothOnly: boolean }[] = [
  { key: 'wrapOffset', label: 'Offset', max: 0.1, skin: 0, cloth: 0.012, clothOnly: false },
  { key: 'wrapSmoothness', label: 'Smoothness', max: 0.15, skin: 0.02, cloth: 0.05, clothOnly: false },
  { key: 'wrapDrape', label: 'Drape', max: 1, skin: 0, cloth: 0.5, clothOnly: true },
  { key: 'wrapDrapeLength', label: 'Drape length', max: 0.5, skin: 0, cloth: 0, clothOnly: true },
  { key: 'wrapOpenTop', label: 'Open top', max: 0.45, skin: 0, cloth: 0, clothOnly: true },
  { key: 'wrapOpenBottom', label: 'Open bottom', max: 0.45, skin: 0, cloth: 0, clothOnly: true },
  { key: 'wrapThickness', label: 'Thickness', max: 0.02, skin: 0, cloth: 0.004, clothOnly: true },
];

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e, props);
  e.append(...children);
  return e;
}

/** What the options are shown for. */
export interface OptionsTarget {
  partId?: string;
  componentId?: string;
  /** a part's label in the list ("Part 3") or the group's name */
  label: string;
}

export interface PartOptionsHost {
  setStatus(text: string, error?: boolean): void;
}

export class PartOptions {
  private doc: EditorDocument;
  private host: PartOptionsHost;
  private box: HTMLElement;
  private target?: OptionsTarget;
  /** A slider is being dragged: re-rendering would replace it under the pointer. */
  private holding = false;
  private renderPending = false;
  /** Sections the user closed, by title. */
  private closed = new Set<string>(JSON.parse(localStorage.getItem('dust3d.closedSections') ?? '[]'));
  private objectUrls: string[] = [];

  constructor(container: HTMLElement, doc: EditorDocument, host: PartOptionsHost) {
    this.doc = doc;
    this.host = host;
    this.box = el('div', { className: 'part-options' });
    container.append(this.box);
  }

  setDocument(doc: EditorDocument) {
    this.doc = doc;
  }

  render(target: OptionsTarget | undefined) {
    this.target = target;
    if (this.holding) {
      this.renderPending = true;
      return;
    }
    this.renderPending = false;
    for (const url of this.objectUrls) URL.revokeObjectURL(url);
    this.objectUrls = [];
    const doc = this.doc;
    const part = target?.partId ? doc.part(target.partId) : undefined;
    const component = target?.componentId ? doc.snapshot.components.get(target.componentId) : undefined;
    if (!target || (!part && !component)) {
      this.box.replaceChildren(el('p', { className: 'rig-hint', textContent: 'Select one part, or click a group, to see its options.' }));
      return;
    }
    this.box.replaceChildren(el('h3', { className: 'options-title', textContent: target.label }), ...this.sections(target, part, component));
  }

  // ---------------------------------------------------------------------------------

  private sections(target: OptionsTarget, part: Attrs | undefined, component: Attrs | undefined): HTMLElement[] {
    const doc = this.doc;
    const out: HTMLElement[] = [];
    const role = part ? part.target || 'Model' : undefined;
    const partId = target.partId;
    const componentId = target.componentId;
    const isGroup = !part;
    const model = role === 'Model';
    const childRoles = new Set(
      componentId ? doc.childrenOf(componentId).map((id) => doc.part(doc.snapshot.components.get(id)?.linkData ?? '')?.target) : [],
    );

    // Part: role, flags, combine
    if (part && partId) {
      const rows: Node[] = [];
      const roleSelect = select(ROLES, role!, (value) => this.setPart(partId, { target: value === 'Model' ? undefined : value }));
      rows.push(field('Role', roleSelect));
      if (componentId && role !== 'CutFace') rows.push(this.partColor(componentId, component));
      const flags: FlagSpec[] = model
        ? [FLAG.mirror, FLAG.subdiv, FLAG.round, FLAG.chamfer, FLAG.hard, FLAG.rings, FLAG.disabled]
        : role === 'ImportedModel'
          ? [FLAG.mirror, FLAG.disabled]
          : role === 'Paint'
            ? [FLAG.mirror, FLAG.round, FLAG.disabled]
            : [FLAG.mirror, FLAG.disabled];
      rows.push(this.flags(partId, part, flags));
      if (role === 'CutFace') rows.push(el('p', { className: 'rig-hint', textContent: `${cutFaceUsage(doc, partId)} Its front profile is the cross-section.` }));
      if (role === 'StitchingLoop') rows.push(this.check('Fill loop interior', '', isTrue(part.fillLoopInterior), (on) => this.setPart(partId, { fillLoopInterior: on ? 'true' : undefined })));
      if (componentId && role !== 'CutFace') rows.push(this.combine(componentId, component));
      out.push(this.section('Part', rows));
    } else if (componentId) {
      out.push(this.section('Group', [this.combine(componentId, component)]));
    }

    if (role === 'ImportedModel' && partId) out.push(this.section('Imported model', this.importedModel(partId, part!)));

    if (model && partId) {
      out.push(this.section('Cut face', [this.cutFace(partId, part!), this.slider({ key: 'cutRotation', label: 'Rotation', min: -1, max: 1, def: 0, scope: 'part', tip: 'Turns the cross-section about the part (±1: half a turn)' })]));
    }

    if ((model || role === 'ImportedModel') && partId) {
      out.push(
        this.section('Deform', [
          this.slider({ key: 'deformThickness', label: 'Thickness', min: 0, max: 2, def: 1, scope: 'part' }),
          this.slider({ key: 'deformWidth', label: 'Width', min: 0, max: 2, def: 1, scope: 'part' }),
          this.check('Unified', 'A deformed width or thickness uses the part’s largest radius at every node', isTrue(part!.deformUnified), (on) => this.setPart(partId, { deformUnified: on ? 'true' : undefined })),
        ]),
      );
    }

    if (model && partId) {
      out.push(
        this.section('Material', [
          this.slider({ key: 'metallic', label: 'Metallic', min: 0, max: 1, def: 0, scope: 'part' }),
          this.slider({ key: 'roughness', label: 'Roughness', min: 0, max: 1, def: 1, scope: 'part' }),
          this.slider({ key: 'emissive', label: 'Glow', min: 0, max: 2, def: 0, scope: 'part', tip: 'Baked into the emissive texture' }),
        ]),
      );
    }

    if (role === 'Paint' && partId) {
      out.push(
        this.section('Paint', [
          this.slider({
            key: 'paintSoftness', label: 'Soft edge', min: 0, max: 1, def: 0, scope: 'part',
            tip: '0: a crisp edge with a fine dark line along it (cloth, leather, metal). More: the colour fades out towards the edge (markings in skin or fur)',
          }),
          el('p', { className: 'rig-hint', textContent: 'Round ends off cuts the stroke square at its ends (a cuff, a belt, the top of a boot).' }),
        ]),
      );
    }

    if (role === 'Hair' && partId) {
      out.push(
        this.section('Hair', [
          this.slider({ key: 'hairStrands', label: 'Strands', min: 1, max: 16, def: 5, scope: 'part', int: true, tip: 'How many strands lie side by side in the lock, across the width of its nodes' }),
          this.slider({ key: 'hairThickness', label: 'Thickness', min: 0.1, max: 2, def: 0.45, scope: 'part', tip: 'How thick a strand is for its width: low for flat locks, 1 or more for round twists' }),
          this.slider({ key: 'hairTip', label: 'Tip', min: 0, max: 1, def: 0.15, scope: 'part', tip: 'The width of a strand at its tip, for its width at the root: 0 comes to a point' }),
          this.slider({ key: 'hairHug', label: 'Hug', min: 0, max: 1, def: 0.5, scope: 'part', tip: 'How closely the lock lies on the head where it is near it: 0 follows the nodes as drawn' }),
        ]),
      );
    }

    if (componentId && role !== 'ImportedModel' && role !== 'CutFace') {
      const rows = [this.textureImage(componentId, component!)];
      if (model) rows.push(this.slider({ key: 'textureDetail', label: 'Detail', min: 0.25, max: 4, def: 1, scope: 'part', tip: 'The part’s share of the texture: 2 gives it twice the texels across (a head with a face painted on it)' }));
      out.push(this.section('Texture', rows));
    }

    if (componentId && (isGroup || model)) out.push(this.section('Ornament', this.ornament(componentId, component!)));

    if (componentId && role !== 'CutFace') {
      out.push(this.section('Shading', [this.slider({ key: 'smoothCutoffDegrees', label: 'Smooth cutoff', min: 0, max: 180, def: 0, step: 1, scope: 'component', tip: 'Edges sharper than this many degrees stay hard in the shading (0: the default smoothing)' })]));
    }

    if (componentId && model && component) out.push(this.section('Equipment', [this.slot(componentId, component)]));

    if (componentId && childRoles.has('StitchingLine')) {
      out.push(
        this.section('Stitching line', [
          this.componentCheck(componentId, 'frontClosed', 'Front closed'),
          this.componentCheck(componentId, 'backClosed', 'Back closed'),
          this.componentCheck(componentId, 'sideClosed', 'Side closed'),
          this.slider({ key: 'targetSegments', label: 'Target segments', min: 0, max: 100, def: 0, int: true, scope: 'component' }),
        ]),
      );
    }

    if (componentId && isGroup && childRoles.has('StitchingLoop')) {
      const closed = isTrue(component!.backClosed);
      const depth = this.slider({ key: 'backCloseDepthRatio', label: 'Depth', min: 0, max: 2, def: 1, scope: 'component' });
      const shape = this.slider({ key: 'backCloseSharpness', label: 'Shape', min: 0, max: 1, def: 0, scope: 'component' });
      for (const row of [depth, shape]) row.classList.toggle('inactive', !closed);
      out.push(this.section('Stitching loop', [this.componentCheck(componentId, 'backClosed', 'Back closed', 'Requires the side profile facing left for a correct cap normal'), depth, shape]));
    }

    if (componentId && isGroup) out.push(this.section('Wrap', this.wrap(componentId, component!)));
    return out;
  }

  // ---------------------------------------------------------------------------------
  // building blocks

  private section(title: string, rows: Node[]): HTMLElement {
    const details = el('details', { className: 'options-section', open: !this.closed.has(title) });
    details.append(el('summary', { textContent: title }), ...rows);
    details.ontoggle = () => {
      if (details.open) this.closed.delete(title);
      else this.closed.add(title);
      localStorage.setItem('dust3d.closedSections', JSON.stringify([...this.closed]));
    };
    return details;
  }

  private setPart(partId: string, attrs: Record<string, string | undefined>) {
    this.doc.edit(() => this.doc.setPartAttributes([partId], attrs));
  }

  private setComponent(componentId: string, attrs: Record<string, string | undefined>) {
    this.doc.edit(() => this.doc.setComponentAttributes([componentId], attrs));
  }

  private value(scope: Scope, key: string): string | undefined {
    const t = this.target!;
    const attrs = scope === 'part' ? this.doc.part(t.partId ?? '') : this.doc.snapshot.components.get(t.componentId ?? '');
    return attrs?.[key];
  }

  /** A live slider: one undo step per drag; double-click resets (removes the attribute). */
  private slider(spec: SliderSpec): HTMLElement {
    const doc = this.doc;
    const t = this.target!;
    const stored = this.value(spec.scope, spec.key);
    const value = stored === undefined || stored === '' ? spec.def : Number(stored);
    const step = spec.step ?? (spec.int ? 1 : (spec.max - spec.min) / 200);
    const range = spec.max - spec.min;
    const decimals = spec.int || range >= 50 ? 0 : range <= 0.25 ? 3 : 2;
    const input = el('input', { type: 'range', min: String(spec.min), max: String(spec.max), step: String(step), value: String(value) });
    const readout = el('output', { textContent: value.toFixed(decimals) });
    const write = (v: number | undefined) => {
      const text = v === undefined ? undefined : spec.int ? String(Math.round(v)) : formatNumber(v);
      const attrs = { [spec.key]: text };
      if (spec.scope === 'part') doc.setPartAttributes([t.partId!], attrs);
      else doc.setComponentAttributes([t.componentId!], attrs);
    };
    input.oninput = () => {
      const v = Number(input.value);
      readout.textContent = v.toFixed(decimals);
      // live while dragging, one undo step per drag
      doc.beginGesture();
      doc.edit(() => write(v === spec.def ? undefined : v));
    };
    input.onpointerdown = () => (this.holding = true);
    input.onpointerup = () => this.release();
    input.onchange = () => {
      doc.endGesture();
      this.release();
    };
    input.ondblclick = () => {
      input.value = String(spec.def);
      readout.textContent = spec.def.toFixed(decimals);
      doc.edit(() => write(undefined));
    };
    const row = el('label', { className: 'anim-param', title: `${spec.tip ? `${spec.tip}\n` : ''}Double-click to reset (${spec.def})` }, el('span', { textContent: spec.label }), input, readout);
    return row;
  }

  private release() {
    if (!this.holding) return;
    this.holding = false;
    if (this.renderPending) this.render(this.target);
  }

  private check(label: string, tip: string, checked: boolean, onChange: (on: boolean) => void): HTMLElement {
    const input = el('input', { type: 'checkbox', checked });
    input.onchange = () => onChange(input.checked);
    return el('label', { className: 'check-row', title: tip }, input, label);
  }

  private componentCheck(componentId: string, key: string, label: string, tip = ''): HTMLElement {
    const on = isTrue(this.value('component', key));
    return this.check(label, tip, on, (checked) => this.setComponent(componentId, { [key]: checked ? 'true' : undefined }));
  }

  private flags(partId: string, part: Attrs, flags: FlagSpec[]): HTMLElement {
    const row = el('div', { className: 'part-flags' });
    for (const flag of flags) {
      const raw = part[flag.key];
      const on = flag.defaultOn ? raw === undefined || raw === '' || isTrue(raw) : isTrue(raw);
      const b = el('button', { type: 'button', className: `flag${on ? ' on' : ''}`, textContent: flag.label, title: flag.tip });
      b.setAttribute('aria-pressed', String(on));
      b.onclick = () => this.setPart(partId, { [flag.key]: flag.defaultOn ? (on ? 'false' : undefined) : on ? 'false' : 'true' });
      row.append(b);
    }
    return row;
  }

  private combine(componentId: string, component: Attrs | undefined): HTMLElement {
    const mode = select(
      COMBINE_MODES.map(([value, label]) => [value, label]),
      component?.combineMode || 'Normal',
      (value) => this.setComponent(componentId, { combineMode: value }),
    );
    mode.title = 'How this joins what comes before it in the list';
    return field('Combine', mode);
  }

  // ---------------------------------------------------------------------------------
  // sections with their own controls

  private cutFace(partId: string, part: Attrs): HTMLElement {
    const doc = this.doc;
    const cutFace = part.cutFace || 'Quad';
    const options: [string, string][] = Object.keys(CUT_FACES).map((name) => [name, name]);
    let number = 0;
    for (const [id, p] of doc.snapshot.parts) {
      number++;
      if (p.target === 'CutFace') options.push([id, p.name || `Part ${number} (custom)`]);
    }
    if (!options.some(([value]) => value === cutFace)) options.push([cutFace, '(missing part)']);
    const face = select(options, cutFace, (value) => this.setPart(partId, { cutFace: value === 'Quad' ? undefined : value }));
    return field('Shape', face, cutFacePreview(cutFacePoints(doc, cutFace), Number(part.cutRotation ?? 0)));
  }

  private importedModel(partId: string, part: Attrs): Node[] {
    const doc = this.doc;
    const id = part.importedModelId;
    const has = !!id && doc.assets.some((a) => a.name === `models/${id}.glb`);
    const use = (glb: Uint8Array) => {
      const modelId = doc.addAsset('model', glb);
      this.setPart(partId, { importedModelId: modelId });
    };
    const importButton = el('button', { type: 'button', textContent: 'Import .glb…' });
    importButton.onclick = async () => {
      const file = await pickFile('.glb,model/gltf-binary');
      if (!file) return;
      const glb = new Uint8Array(await file.arrayBuffer());
      if (glb.length < 12 || new DataView(glb.buffer).getUint32(0, true) !== 0x46546c67) return this.host.setStatus(`${file.name}: not a binary glTF (.glb)`, true);
      use(glb);
    };
    const headButton = el('button', { type: 'button', textContent: 'Human head', title: 'A human head to build a character’s head on: the face, ears and neck are there; add hair, eye colour and brows with tubes and paint' });
    headButton.onclick = async () => {
      const response = await fetch(humanHeadUrl);
      if (!response.ok) return this.host.setStatus(`Human head: HTTP ${response.status}`, true);
      use(new Uint8Array(await response.arrayBuffer()));
    };
    return [
      el('div', { className: 'button-row' }, importButton, headButton),
      el('p', { className: 'rig-hint', textContent: has ? 'The model is fitted along the part’s nodes: its height follows them, and their radii set its width.' : id ? 'Its model is missing from this file.' : 'No model yet.' }),
      this.slider({ key: 'cutRotation', label: 'Rotation', min: -1, max: 1, def: 0, scope: 'part', tip: 'Turns the model about the part (±1: half a turn)' }),
    ];
  }

  private textureImage(componentId: string, component: Attrs): HTMLElement {
    const doc = this.doc;
    const id = component.colorImageId;
    const asset = id ? doc.assets.find((a) => a.name === `images/${id}.png`) : undefined;
    const preview = el('div', { className: 'image-preview', title: 'The colour texture for this part (or every part in the group)' });
    if (asset) {
      const url = URL.createObjectURL(new Blob([asset.data as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
      this.objectUrls.push(url);
      preview.style.backgroundImage = `url("${url}")`;
    } else {
      preview.textContent = id ? 'missing' : 'none';
    }
    const choose = el('button', { type: 'button', textContent: asset ? 'Replace…' : 'Choose…' });
    choose.onclick = async () => {
      const file = await pickFile('image/*');
      if (!file) return;
      try {
        const png = await imageToPng(file);
        const imageId = doc.addAsset('image', png);
        this.setComponent(componentId, { colorImageId: imageId });
      } catch {
        this.host.setStatus(`${file.name}: not an image this browser can read`, true);
      }
    };
    const clear = el('button', { type: 'button', textContent: 'Clear', disabled: !id });
    clear.onclick = () => this.setComponent(componentId, { colorImageId: undefined });
    return el('div', { className: 'rig-row' }, el('label', { textContent: 'Image' }), preview, choose, clear);
  }

  private ornament(componentId: string, component: Attrs): Node[] {
    const kind = component.ornament ?? '';
    const rows: Node[] = [
      field(
        'Kind',
        select(
          [['', 'None'], ['Knotwork', 'Knotwork'], ['Braid', 'Braid'], ['Diamonds', 'Diamonds'], ['Strands', 'Strands']],
          kind,
          (value) => this.setComponent(componentId, { ornament: value || undefined }),
        ),
      ),
    ];
    if (kind) {
      rows.push(
        this.colorField(componentId, 'ornamentColor', 'Colour', 'The colour of the ornament (Auto: a darker tone of the part’s colour)', '#404040'),
        this.slider({ key: 'ornamentScale', label: 'Size', min: 0.005, max: 0.2, def: 0.03, step: 0.001, scope: 'component', tip: 'The size of one repeat, in model units (fitted to a whole number of repeats)' }),
        this.slider({ key: 'ornamentRelief', label: 'Relief', min: 0, max: 2, def: 1, scope: 'component', tip: 'How far the ornament stands out of the surface in the normal map (0: colour only)' }),
      );
    } else {
      rows.push(el('p', { className: 'rig-hint', textContent: 'Knotwork, a braid, quilted diamonds or strands worked into the surface, baked into the colour and normal textures.' }));
    }
    return rows;
  }

  /** A colour attribute with Auto (the attribute removed). Stored as #rrggbb. */
  /** The part's colour (#AARRGGBB, as the desktop stores it). */
  private partColor(componentId: string, component: Attrs | undefined): HTMLElement {
    const doc = this.doc;
    const hex = (component?.color ?? '#ffffffff').replace('#', '');
    const input = el('input', { type: 'color', className: 'swatch', value: `#${hex.length === 8 ? hex.slice(2) : hex.slice(0, 6)}`, title: 'Colour' });
    input.oninput = () => {
      doc.beginGesture();
      doc.edit(() => doc.setComponentAttributes([componentId], { color: `#ff${input.value.slice(1)}` }));
    };
    input.onchange = () => doc.endGesture();
    return field('Colour', input);
  }

  private colorField(componentId: string, key: string, label: string, tip: string, initial: string): HTMLElement {
    const doc = this.doc;
    const value = this.value('component', key);
    const input = el('input', { type: 'color', className: 'swatch', value: value || initial, title: tip });
    input.classList.toggle('auto', !value);
    input.oninput = () => {
      doc.beginGesture();
      doc.edit(() => doc.setComponentAttributes([componentId], { [key]: input.value }));
    };
    input.onchange = () => doc.endGesture();
    const auto = el('button', { type: 'button', textContent: 'Auto', className: `flag${value ? '' : ' on'}`, title: 'Automatic colour' });
    auto.onclick = () => this.setComponent(componentId, { [key]: undefined });
    return el('div', { className: 'rig-row', title: tip }, el('label', { textContent: label }), input, auto);
  }

  /** The desktop keeps an equipment slot as a suffix of the component name ("vest @armor/2"). */
  private slot(componentId: string, component: Attrs): HTMLElement {
    const full = component.name ?? '';
    const mark = full.lastIndexOf(' @');
    const base = mark >= 0 ? full.slice(0, mark) : full;
    const slot = mark >= 0 ? full.slice(mark + 2) : '';
    const input = el('input', { type: 'text', value: slot, placeholder: 'slot/variant, e.g. armor/2', autocomplete: 'off', title: 'Equipment slot and variant, for game export (the desktop’s glTF extras). Empty: always shown.' });
    input.setAttribute('data-1p-ignore', '');
    input.setAttribute('data-lpignore', 'true');
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') input.blur();
    };
    input.onchange = () => {
      const value = input.value.trim();
      const name = value ? `${base} @${value}` : base;
      if (name !== full) this.setComponent(componentId, { name: name || undefined });
    };
    return field('Slot', input);
  }

  private wrap(componentId: string, component: Attrs): Node[] {
    const doc = this.doc;
    const mode = component.wrap ?? '';
    const cloth = mode === 'Cloth';
    const rows: Node[] = [
      field(
        'Mode',
        select([['', 'None'], ['Skin', 'Creature skin'], ['Cloth', 'Cloth']], mode, (value) => this.setComponent(componentId, { wrap: value || undefined })),
      ),
    ];
    if (!mode) {
      rows.push(el('p', { className: 'rig-hint', textContent: 'Creature skin replaces the children with one seamless skin over them. Cloth keeps them and adds a loose garment over them.' }));
      return rows;
    }
    for (const s of WRAP_SETTINGS) {
      if (s.clothOnly && !cloth) continue;
      rows.push(this.slider({ key: s.key, label: s.label, min: 0, max: s.max, def: cloth ? s.cloth : s.skin, step: s.max / 200, scope: 'component' }));
    }
    const keepValue = component.wrapKeep;
    rows.push(
      this.check(
        'Keep children',
        'Show the children under the wrap (a garment over the body). Off: the children only shape the wrap.',
        keepValue === undefined || keepValue === '' ? cloth : isTrue(keepValue),
        (on) => this.setComponent(componentId, { wrapKeep: on ? 'true' : 'false' }),
      ),
    );
    // Weights from: a group outside this one (a garment takes its weights from the body)
    const inside = new Set<string>([componentId]);
    const stack = [componentId];
    while (stack.length) for (const child of splitIds(doc.snapshot.components.get(stack.pop()!)?.children)) if (!inside.has(child)) (inside.add(child), stack.push(child));
    const groups: [string, string][] = [['', 'Own children']];
    for (const [id, c] of doc.snapshot.components) if (doc.isGroup(id) && !inside.has(id)) groups.push([id, c.name || 'Group']);
    const bindTo = select(groups, component.wrapBindTo ?? '', (value) => this.setComponent(componentId, { wrapBindTo: value || undefined }));
    bindTo.title = 'Where the skin weights come from: pick the body a garment is worn over, so both bend alike';
    rows.push(field('Weights', bindTo));
    rows.push(this.slider({ key: 'wrapFaces', label: 'Faces', min: 64, max: 20000, def: cloth ? 1200 : 1600, step: 16, int: true, scope: 'component' }));
    const pattern = component.wrapPattern ?? '';
    rows.push(
      field(
        'Pattern',
        select(
          [['', 'None'], ['Spots', 'Spots'], ['Rosettes', 'Rosettes'], ['Stripes', 'Stripes'], ['Patches', 'Patches'], ['Mottled', 'Mottled'], ['Scales', 'Scales'], ['Hide', 'Hide']],
          pattern,
          (value) => this.setComponent(componentId, { wrapPattern: value || undefined }),
        ),
      ),
    );
    if (pattern) {
      rows.push(
        this.colorField(componentId, 'wrapPatternColor', 'Colour', 'The colour of the pattern (Auto: a dark tone of the base colour)', '#281e14'),
        this.slider({ key: 'wrapPatternScale', label: 'Pattern size', min: 0.01, max: 0.3, def: 0.06, step: 0.001, scope: 'component', tip: 'The size of one spot, rosette or stripe, in model units' }),
      );
    }
    rows.push(
      this.slider({ key: 'wrapBelly', label: 'Lighter belly', min: 0, max: 1, def: 0, scope: 'component', tip: 'Countershading: how much lighter the underside is (the pattern fades there too)' }),
      this.slider({ key: 'wrapWrinkles', label: 'Wrinkles', min: 0, max: 1, def: 0, scope: 'component', tip: 'Folds baked into a normal map, from where the cloth rests on the body it is bound to and where it hangs free' }),
      this.slider({ key: 'wrapWrinkleSize', label: 'Wrinkle size', min: 0.2, max: 4, def: 1, scope: 'component', tip: 'How wide the folds are: 1 is a natural fold width for the size of the figure' }),
    );
    return rows;
  }
}

// ---------------------------------------------------------------------------------

function field(label: string, ...controls: Node[]): HTMLElement {
  return el('div', { className: 'rig-row' }, el('label', { textContent: label }), ...controls);
}

function select(options: [string, string][], value: string, onChange: (value: string) => void): HTMLSelectElement {
  const s = el('select');
  s.append(...options.map(([v, label]) => new Option(label, v)));
  s.value = value;
  s.onchange = () => onChange(s.value);
  return s;
}

function cutFaceUsage(doc: EditorDocument, partId: string): string {
  let count = 0;
  for (const p of doc.snapshot.parts.values()) if (p.cutFace === partId) count++;
  for (const n of doc.snapshot.nodes.values()) if (n.cutFace === partId) count++;
  return count === 0 ? 'Not used by any part.' : count === 1 ? 'Used by 1 part.' : `Used by ${count} parts.`;
}

/**
 * The cross-section of a cut face: a preset's points, or a cut-face part's front profile
 * (MeshGenerator::cutFaceStringToCutTemplate and cutFacePointsFromNodes: a ring is its
 * nodes; an open chain, from the end towards the lower left, is outlined by the radii).
 */
export function cutFacePoints(doc: EditorDocument, cutFace: string): [number, number][] {
  if (CUT_FACES[cutFace]) return CUT_FACES[cutFace];
  const nodes = new Map(
    [...doc.snapshot.nodes.entries()]
      .filter(([, n]) => n.partId === cutFace)
      .map(([id, n]) => [id, { x: Number(n.x), y: -Number(n.y), r: Number(n.radius) }]),
  );
  if (nodes.size < 2) return CUT_FACES.Quad;
  const neighbours = (id: string) => doc.edgesOf(id).map((e) => doc.neighborOf(e, id)!).filter((n) => nodes.has(n));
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
  // centred, fitted to the unit circle (the preview is scaled to fit anyway)
  const mx = points.reduce((s, p) => s + p[0], 0) / points.length;
  const my = points.reduce((s, p) => s + p[1], 0) / points.length;
  const r = Math.max(...points.map((p) => Math.hypot(p[0] - mx, p[1] - my))) || 1;
  return points.map(([x, y]) => [(x - mx) / r, (y - my) / r]);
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

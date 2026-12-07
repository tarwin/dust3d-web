// The options of the selected part or group: the desktop's component property widget
// (application/sources/component_property_widget.cc), with its sections, ranges and
// defaults, shown for the roles the desktop shows them for. Described here as data
// (sections of rows) for components/PartOptions.vue to show.
//
// Every setting is an attribute of the part or of its component. A value equal to the
// core's default is removed rather than written; double-clicking a slider resets it.

import humanHeadUrl from '../../vendor/dust3d/application/resources/human_head.glb?url';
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
type Attrs2 = Record<string, string | undefined>;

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

/** What the options are shown for. */
export interface OptionsTarget {
  partId?: string;
  componentId?: string;
  /** several parts selected: the options they share (see multiPartSections) */
  partIds?: string[];
  /** a part's label in the list ("Part 3") or the group's name */
  label: string;
}

export interface SliderRow {
  kind: 'slider';
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  decimals: number;
  value: number;
  tip?: string;
  inactive?: boolean;
  /** writes the attribute (undefined removes it); call inside doc.edit */
  write(value: number | undefined): void;
}

export type Row =
  | SliderRow
  | { kind: 'select'; key: string; label: string; options: [string, string][]; value: string; title?: string; set(value: string): void; cutFace?: { points: [number, number][]; rotation: number } }
  | { kind: 'check'; key: string; label: string; tip: string; checked: boolean; set(on: boolean): void }
  | { kind: 'flags'; key: string; flags: { key: string; label: string; tip: string; on: boolean; toggle(): void }[] }
  | { kind: 'hint'; key: string; text: string }
  /** a colour; with auto, it may be unset (Auto) */
  | { kind: 'color'; key: string; label: string; tip: string; value: string; auto?: { on: boolean; set(): void }; write(hex: string): void }
  | { kind: 'image'; key: string; data?: Uint8Array; state: 'set' | 'missing' | 'none'; choose(): void; clear(): void }
  | { kind: 'buttons'; key: string; buttons: { label: string; title?: string; action(): void }[] }
  | { kind: 'text'; key: string; label: string; value: string; placeholder: string; title: string; set(value: string): void };

export interface Section {
  title: string;
  rows: Row[];
}

/** The sections for a part or group; empty when there is nothing to show. */
export function optionSections(doc: EditorDocument, target: OptionsTarget, setStatus: (text: string, warn?: boolean) => void): Section[] {
  if (target.partIds) return multiPartSections(doc, target.partIds, setStatus);
  const part = target.partId ? doc.part(target.partId) : undefined;
  const component = target.componentId ? doc.snapshot.components.get(target.componentId) : undefined;
  if (!part && !component) return [];
  const out: Section[] = [];
  const role = part ? part.target || 'Model' : undefined;
  const partId = target.partId;
  const componentId = target.componentId;
  const isGroup = !part;
  const model = role === 'Model';
  const childRoles = new Set(componentId ? doc.childrenOf(componentId).map((id) => doc.part(doc.snapshot.components.get(id)?.linkData ?? '')?.target) : []);

  const setPart = (attrs: Attrs2) => doc.edit(() => doc.setPartAttributes([partId!], attrs));
  const setComponent = (attrs: Attrs2) => doc.edit(() => doc.setComponentAttributes([componentId!], attrs));
  const value = (scope: Scope, key: string) => (scope === 'part' ? part : component)?.[key];

  const slider = (spec: { key: string; label: string; min: number; max: number; def: number; scope: Scope; step?: number; int?: boolean; tip?: string }): SliderRow => {
    const stored = value(spec.scope, spec.key);
    const range = spec.max - spec.min;
    return {
      kind: 'slider',
      key: spec.key,
      label: spec.label,
      min: spec.min,
      max: spec.max,
      def: spec.def,
      step: spec.step ?? (spec.int ? 1 : range / 200),
      decimals: spec.int || range >= 50 ? 0 : range <= 0.25 ? 3 : 2,
      value: stored === undefined || stored === '' ? spec.def : Number(stored),
      tip: spec.tip,
      write: (v) => {
        const text = v === undefined || v === spec.def ? undefined : spec.int ? String(Math.round(v)) : formatNumber(v);
        if (spec.scope === 'part') doc.setPartAttributes([partId!], { [spec.key]: text });
        else doc.setComponentAttributes([componentId!], { [spec.key]: text });
      },
    };
  };
  const check = (key: string, label: string, tip: string, checked: boolean, set: (on: boolean) => void): Row => ({ kind: 'check', key, label, tip, checked, set });
  const componentCheck = (key: string, label: string, tip = '') =>
    check(key, label, tip, isTrue(value('component', key)), (on) => setComponent({ [key]: on ? 'true' : undefined }));
  const hint = (key: string, text: string): Row => ({ kind: 'hint', key, text });
  const combine = (): Row => ({
    kind: 'select',
    key: 'combineMode',
    label: 'Combine',
    options: COMBINE_MODES.map(([v, label]) => [v, label]),
    value: component?.combineMode || 'Normal',
    title: 'How this joins what comes before it in the list',
    set: (v) => setComponent({ combineMode: v }),
  });
  const colorField = (key: string, label: string, tip: string, initial: string): Row => {
    const stored = value('component', key);
    return {
      kind: 'color',
      key,
      label,
      tip,
      value: stored || initial,
      auto: { on: !stored, set: () => setComponent({ [key]: undefined }) },
      write: (hex) => doc.setComponentAttributes([componentId!], { [key]: hex }),
    };
  };

  // Part: role, colour, flags, combine
  if (part && partId) {
    const rows: Row[] = [];
    rows.push({ kind: 'select', key: 'target', label: 'Role', options: ROLES, value: role!, set: (v) => setPart({ target: v === 'Model' ? undefined : v }) });
    if (componentId && role !== 'CutFace') {
      const hex = (component?.color ?? '#ffffffff').replace('#', '');
      rows.push({
        kind: 'color',
        key: 'color',
        label: 'Colour',
        tip: 'Colour',
        value: `#${hex.length === 8 ? hex.slice(2) : hex.slice(0, 6)}`,
        write: (h) => doc.setComponentAttributes([componentId], { color: `#ff${h.slice(1)}` }),
      });
    }
    const flags: FlagSpec[] = model
      ? [FLAG.mirror, FLAG.subdiv, FLAG.round, FLAG.chamfer, FLAG.hard, FLAG.rings, FLAG.disabled]
      : role === 'ImportedModel'
        ? [FLAG.mirror, FLAG.disabled]
        : role === 'Paint'
          ? [FLAG.mirror, FLAG.round, FLAG.disabled]
          : [FLAG.mirror, FLAG.disabled];
    rows.push({
      kind: 'flags',
      key: 'flags',
      flags: flags.map((flag) => {
        const raw = part[flag.key];
        const on = flag.defaultOn ? raw === undefined || raw === '' || isTrue(raw) : isTrue(raw);
        return { key: flag.key, label: flag.label, tip: flag.tip, on, toggle: () => setPart({ [flag.key]: flag.defaultOn ? (on ? 'false' : undefined) : on ? 'false' : 'true' }) };
      }),
    });
    if (role === 'CutFace') rows.push(hint('cutFaceUsage', `${cutFaceUsage(doc, partId)} Its front profile is the cross-section.`));
    if (role === 'StitchingLoop') rows.push(check('fillLoopInterior', 'Fill loop interior', '', isTrue(part.fillLoopInterior), (on) => setPart({ fillLoopInterior: on ? 'true' : undefined })));
    if (componentId && role !== 'CutFace') rows.push(combine());
    out.push({ title: 'Part', rows });
  } else if (componentId) {
    out.push({ title: 'Group', rows: [combine()] });
  }

  if (role === 'ImportedModel' && partId) {
    const id = part!.importedModelId;
    const has = !!id && doc.assets.some((a) => a.name === `models/${id}.glb`);
    const use = (glb: Uint8Array) => {
      const modelId = doc.addAsset('model', glb);
      setPart({ importedModelId: modelId });
    };
    out.push({
      title: 'Imported model',
      rows: [
        {
          kind: 'buttons',
          key: 'import',
          buttons: [
            {
              label: 'Import .glb…',
              action: async () => {
                const file = await pickFile('.glb,model/gltf-binary');
                if (!file) return;
                const glb = new Uint8Array(await file.arrayBuffer());
                if (glb.length < 12 || new DataView(glb.buffer).getUint32(0, true) !== 0x46546c67) return setStatus(`${file.name}: not a binary glTF (.glb)`, true);
                use(glb);
              },
            },
            {
              label: 'Human head',
              title: 'A human head to build a character’s head on: the face, ears and neck are there; add hair, eye colour and brows with tubes and paint',
              action: async () => {
                const response = await fetch(humanHeadUrl);
                if (!response.ok) return setStatus(`Human head: HTTP ${response.status}`, true);
                use(new Uint8Array(await response.arrayBuffer()));
              },
            },
          ],
        },
        hint('importedHint', has ? 'The model is fitted along the part’s nodes: its height follows them, and their radii set its width.' : id ? 'Its model is missing from this file.' : 'No model yet.'),
        slider({ key: 'cutRotation', label: 'Rotation', min: -1, max: 1, def: 0, scope: 'part', tip: 'Turns the model about the part (±1: half a turn)' }),
      ],
    });
  }

  if (model && partId) {
    const cutFace = part!.cutFace || 'Quad';
    const options: [string, string][] = Object.keys(CUT_FACES).map((name) => [name, name]);
    let number = 0;
    for (const [id, p] of doc.snapshot.parts) {
      number++;
      if (p.target === 'CutFace') options.push([id, p.name || `Part ${number} (custom)`]);
    }
    if (!options.some(([v]) => v === cutFace)) options.push([cutFace, '(missing part)']);
    out.push({
      title: 'Cut face',
      rows: [
        {
          kind: 'select',
          key: 'cutFace',
          label: 'Shape',
          options,
          value: cutFace,
          set: (v) => setPart({ cutFace: v === 'Quad' ? undefined : v }),
          cutFace: { points: cutFacePoints(doc, cutFace), rotation: Number(part!.cutRotation ?? 0) },
        },
        slider({ key: 'cutRotation', label: 'Rotation', min: -1, max: 1, def: 0, scope: 'part', tip: 'Turns the cross-section about the part (±1: half a turn)' }),
      ],
    });
  }

  if ((model || role === 'ImportedModel') && partId) {
    out.push({
      title: 'Deform',
      rows: [
        slider({ key: 'deformThickness', label: 'Thickness', min: 0, max: 2, def: 1, scope: 'part' }),
        slider({ key: 'deformWidth', label: 'Width', min: 0, max: 2, def: 1, scope: 'part' }),
        check('deformUnified', 'Unified', 'A deformed width or thickness uses the part’s largest radius at every node', isTrue(part!.deformUnified), (on) => setPart({ deformUnified: on ? 'true' : undefined })),
      ],
    });
  }

  if (model && partId) {
    out.push({
      title: 'Material',
      rows: [
        slider({ key: 'metallic', label: 'Metallic', min: 0, max: 1, def: 0, scope: 'part' }),
        slider({ key: 'roughness', label: 'Roughness', min: 0, max: 1, def: 1, scope: 'part' }),
        slider({ key: 'emissive', label: 'Glow', min: 0, max: 2, def: 0, scope: 'part', tip: 'Baked into the emissive texture' }),
      ],
    });
  }

  if (role === 'Paint' && partId) {
    out.push({
      title: 'Paint',
      rows: [
        slider({
          key: 'paintSoftness', label: 'Soft edge', min: 0, max: 1, def: 0, scope: 'part',
          tip: '0: a crisp edge with a fine dark line along it (cloth, leather, metal). More: the colour fades out towards the edge (markings in skin or fur)',
        }),
        hint('paintHint', 'Round ends off cuts the stroke square at its ends (a cuff, a belt, the top of a boot).'),
      ],
    });
  }

  if (role === 'Hair' && partId) {
    out.push({
      title: 'Hair',
      rows: [
        slider({ key: 'hairStrands', label: 'Strands', min: 1, max: 16, def: 5, scope: 'part', int: true, tip: 'How many strands lie side by side in the lock, across the width of its nodes' }),
        slider({ key: 'hairThickness', label: 'Thickness', min: 0.1, max: 2, def: 0.45, scope: 'part', tip: 'How thick a strand is for its width: low for flat locks, 1 or more for round twists' }),
        slider({ key: 'hairTip', label: 'Tip', min: 0, max: 1, def: 0.15, scope: 'part', tip: 'The width of a strand at its tip, for its width at the root: 0 comes to a point' }),
        slider({ key: 'hairHug', label: 'Hug', min: 0, max: 1, def: 0.5, scope: 'part', tip: 'How closely the lock lies on the head where it is near it: 0 follows the nodes as drawn' }),
      ],
    });
  }

  if (componentId && role !== 'ImportedModel' && role !== 'CutFace') {
    const id = component!.colorImageId;
    const asset = id ? doc.assets.find((a) => a.name === `images/${id}.png`) : undefined;
    const rows: Row[] = [
      {
        kind: 'image',
        key: 'colorImageId',
        data: asset?.data,
        state: asset ? 'set' : id ? 'missing' : 'none',
        choose: async () => {
          const file = await pickFile('image/*');
          if (!file) return;
          try {
            const png = await imageToPng(file);
            const imageId = doc.addAsset('image', png);
            setComponent({ colorImageId: imageId });
          } catch {
            setStatus(`${file.name}: not an image this browser can read`, true);
          }
        },
        clear: () => setComponent({ colorImageId: undefined }),
      },
    ];
    if (model) rows.push(slider({ key: 'textureDetail', label: 'Detail', min: 0.25, max: 4, def: 1, scope: 'part', tip: 'The part’s share of the texture: 2 gives it twice the texels across (a head with a face painted on it)' }));
    out.push({ title: 'Texture', rows });
  }

  if (componentId && (isGroup || model)) {
    const kind = component!.ornament ?? '';
    const rows: Row[] = [
      {
        kind: 'select',
        key: 'ornament',
        label: 'Kind',
        options: [['', 'None'], ['Knotwork', 'Knotwork'], ['Braid', 'Braid'], ['Diamonds', 'Diamonds'], ['Strands', 'Strands']],
        value: kind,
        set: (v) => setComponent({ ornament: v || undefined }),
      },
    ];
    if (kind) {
      rows.push(
        colorField('ornamentColor', 'Colour', 'The colour of the ornament (Auto: a darker tone of the part’s colour)', '#404040'),
        slider({ key: 'ornamentScale', label: 'Size', min: 0.005, max: 0.2, def: 0.03, step: 0.001, scope: 'component', tip: 'The size of one repeat, in model units (fitted to a whole number of repeats)' }),
        slider({ key: 'ornamentRelief', label: 'Relief', min: 0, max: 2, def: 1, scope: 'component', tip: 'How far the ornament stands out of the surface in the normal map (0: colour only)' }),
      );
    } else {
      rows.push(hint('ornamentHint', 'Knotwork, a braid, quilted diamonds or strands worked into the surface, baked into the colour and normal textures.'));
    }
    out.push({ title: 'Ornament', rows });
  }

  if (componentId && role !== 'CutFace') {
    out.push({ title: 'Shading', rows: [slider({ key: 'smoothCutoffDegrees', label: 'Smooth cutoff', min: 0, max: 180, def: 0, step: 1, scope: 'component', tip: 'Edges sharper than this many degrees stay hard in the shading (0: the default smoothing)' })] });
  }

  if (componentId && model && component) {
    // the desktop keeps an equipment slot as a suffix of the component name ("vest @armor/2")
    const full = component.name ?? '';
    const mark = full.lastIndexOf(' @');
    const base = mark >= 0 ? full.slice(0, mark) : full;
    out.push({
      title: 'Equipment',
      rows: [
        {
          kind: 'text',
          key: 'slot',
          label: 'Slot',
          value: mark >= 0 ? full.slice(mark + 2) : '',
          placeholder: 'slot/variant, e.g. armor/2',
          title: 'Equipment slot and variant, for game export (the desktop’s glTF extras). Empty: always shown.',
          set: (v) => {
            const slotValue = v.trim();
            const name = slotValue ? `${base} @${slotValue}` : base;
            if (name !== full) setComponent({ name: name || undefined });
          },
        },
      ],
    });
  }

  if (componentId && childRoles.has('StitchingLine')) {
    out.push({
      title: 'Stitching line',
      rows: [
        componentCheck('frontClosed', 'Front closed'),
        componentCheck('backClosed', 'Back closed'),
        componentCheck('sideClosed', 'Side closed'),
        slider({ key: 'targetSegments', label: 'Target segments', min: 0, max: 100, def: 0, int: true, scope: 'component' }),
      ],
    });
  }

  if (componentId && isGroup && childRoles.has('StitchingLoop')) {
    const closed = isTrue(component!.backClosed);
    const depth = slider({ key: 'backCloseDepthRatio', label: 'Depth', min: 0, max: 2, def: 1, scope: 'component' });
    const shape = slider({ key: 'backCloseSharpness', label: 'Shape', min: 0, max: 1, def: 0, scope: 'component' });
    depth.inactive = shape.inactive = !closed;
    out.push({ title: 'Stitching loop', rows: [componentCheck('backClosed', 'Back closed', 'Requires the side profile facing left for a correct cap normal'), depth, shape] });
  }

  if (componentId && isGroup) out.push({ title: 'Wrap', rows: wrapRows() });
  return out;

  function wrapRows(): Row[] {
    const c = component!;
    const mode = c.wrap ?? '';
    const cloth = mode === 'Cloth';
    const rows: Row[] = [
      { kind: 'select', key: 'wrap', label: 'Mode', options: [['', 'None'], ['Skin', 'Creature skin'], ['Cloth', 'Cloth']], value: mode, set: (v) => setComponent({ wrap: v || undefined }) },
    ];
    if (!mode) {
      rows.push(hint('wrapHint', 'Creature skin replaces the children with one seamless skin over them. Cloth keeps them and adds a loose garment over them.'));
      return rows;
    }
    for (const s of WRAP_SETTINGS) {
      if (s.clothOnly && !cloth) continue;
      rows.push(slider({ key: s.key, label: s.label, min: 0, max: s.max, def: cloth ? s.cloth : s.skin, step: s.max / 200, scope: 'component' }));
    }
    const keepValue = c.wrapKeep;
    rows.push(
      check(
        'wrapKeep',
        'Keep children',
        'Show the children under the wrap (a garment over the body). Off: the children only shape the wrap.',
        keepValue === undefined || keepValue === '' ? cloth : isTrue(keepValue),
        (on) => setComponent({ wrapKeep: on ? 'true' : 'false' }),
      ),
    );
    // weights from: a group outside this one (a garment takes its weights from the body)
    const inside = new Set<string>([componentId!]);
    const stack = [componentId!];
    while (stack.length) for (const child of splitIds(doc.snapshot.components.get(stack.pop()!)?.children)) if (!inside.has(child)) (inside.add(child), stack.push(child));
    const groups: [string, string][] = [['', 'Own children']];
    for (const [id, g] of doc.snapshot.components) if (doc.isGroup(id) && !inside.has(id)) groups.push([id, g.name || 'Group']);
    rows.push({
      kind: 'select',
      key: 'wrapBindTo',
      label: 'Weights',
      options: groups,
      value: c.wrapBindTo ?? '',
      title: 'Where the skin weights come from: pick the body a garment is worn over, so both bend alike',
      set: (v) => setComponent({ wrapBindTo: v || undefined }),
    });
    rows.push(slider({ key: 'wrapFaces', label: 'Faces', min: 64, max: 20000, def: cloth ? 1200 : 1600, step: 16, int: true, scope: 'component' }));
    const pattern = c.wrapPattern ?? '';
    rows.push({
      kind: 'select',
      key: 'wrapPattern',
      label: 'Pattern',
      options: [['', 'None'], ['Spots', 'Spots'], ['Rosettes', 'Rosettes'], ['Stripes', 'Stripes'], ['Patches', 'Patches'], ['Mottled', 'Mottled'], ['Scales', 'Scales'], ['Hide', 'Hide']],
      value: pattern,
      set: (v) => setComponent({ wrapPattern: v || undefined }),
    });
    if (pattern) {
      rows.push(
        colorField('wrapPatternColor', 'Colour', 'The colour of the pattern (Auto: a dark tone of the base colour)', '#281e14'),
        slider({ key: 'wrapPatternScale', label: 'Pattern size', min: 0.01, max: 0.3, def: 0.06, step: 0.001, scope: 'component', tip: 'The size of one spot, rosette or stripe, in model units' }),
      );
    }
    rows.push(
      slider({ key: 'wrapBelly', label: 'Lighter belly', min: 0, max: 1, def: 0, scope: 'component', tip: 'Countershading: how much lighter the underside is (the pattern fades there too)' }),
      slider({ key: 'wrapWrinkles', label: 'Wrinkles', min: 0, max: 1, def: 0, scope: 'component', tip: 'Folds baked into a normal map, from where the cloth rests on the body it is bound to and where it hangs free' }),
      slider({ key: 'wrapWrinkleSize', label: 'Wrinkle size', min: 0.2, max: 4, def: 1, scope: 'component', tip: 'How wide the folds are: 1 is a natural fold width for the size of the figure' }),
    );
    return rows;
  }
}

/** The value most of the given ones have (the desktop shows the most common colour). */
function mostCommon<T>(values: T[]): T | undefined {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: T | undefined;
  let bestCount = 0;
  for (const [v, n] of counts) if (n > bestCount) (best = v), (bestCount = n);
  return best;
}

/**
 * Several parts selected: what the desktop offers for them (colour, combine mode,
 * smoothing, texture image, and the ornament for model parts), plus the part flags.
 * Each change applies to every selected part; where they differ the most common value
 * shows, and a select offers "Mixed" until one is picked.
 */
function multiPartSections(doc: EditorDocument, partIds: string[], setStatus: (text: string, warn?: boolean) => void): Section[] {
  const parts = partIds.map((id) => doc.part(id)).filter((p) => !!p);
  const componentIds = partIds.map((id) => doc.componentOfPart(id)).filter((id): id is string => !!id);
  const components = componentIds.map((id) => doc.snapshot.components.get(id)!);
  const roles = new Set(parts.map((p) => p.target || 'Model'));
  const setParts = (attrs: Attrs2) => doc.edit(() => doc.setPartAttributes(partIds, attrs));
  const setComponents = (attrs: Attrs2) => doc.edit(() => doc.setComponentAttributes(componentIds, attrs));
  const mixedSelect = (key: string, label: string, options: [string, string][], values: string[], set: (v: string) => void, title?: string): Row => {
    const same = new Set(values).size === 1;
    return {
      kind: 'select',
      key,
      label,
      title,
      options: same ? options : [['\u0000mixed', 'Mixed'], ...options],
      value: same ? values[0] : '\u0000mixed',
      set: (v) => v !== '\u0000mixed' && set(v),
    };
  };
  const slider = (spec: { key: string; label: string; min: number; max: number; def: number; step?: number; tip?: string }): SliderRow => {
    const stored = mostCommon(components.map((c) => c[spec.key] ?? ''));
    const range = spec.max - spec.min;
    return {
      kind: 'slider',
      key: spec.key,
      label: spec.label,
      min: spec.min,
      max: spec.max,
      def: spec.def,
      step: spec.step ?? range / 200,
      decimals: range >= 50 ? 0 : range <= 0.25 ? 3 : 2,
      value: stored ? Number(stored) : spec.def,
      tip: `${spec.tip ? `${spec.tip}. ` : ''}Sets every selected part`,
      write: (v) => doc.setComponentAttributes(componentIds, { [spec.key]: v === undefined || v === spec.def ? undefined : formatNumber(v) }),
    };
  };
  const out: Section[] = [];

  // Parts: flags, colour, combine
  const rows: Row[] = [];
  const special = !roles.has('Model') || roles.size > 1;
  const flags: FlagSpec[] = special ? [FLAG.mirror, FLAG.disabled] : [FLAG.mirror, FLAG.subdiv, FLAG.round, FLAG.chamfer, FLAG.hard, FLAG.rings, FLAG.disabled];
  rows.push({
    kind: 'flags',
    key: 'flags',
    flags: flags.map((flag) => {
      const isOn = (raw: string | undefined) => (flag.defaultOn ? raw === undefined || raw === '' || isTrue(raw) : isTrue(raw));
      const on = parts.every((p) => isOn(p[flag.key]));
      const some = !on && parts.some((p) => isOn(p[flag.key]));
      return {
        key: flag.key,
        label: flag.label,
        tip: `${flag.tip}${some ? '. On for some of the selected parts' : ''}`,
        on,
        // all on: all off; otherwise all on
        toggle: () => setParts({ [flag.key]: flag.defaultOn ? (on ? 'false' : undefined) : on ? 'false' : 'true' }),
      };
    }),
  });
  const colored = components.filter((_, i) => doc.part(doc.snapshot.components.get(componentIds[i])?.linkData ?? '')?.target !== 'CutFace');
  if (colored.length) {
    const hexOf = (argb: string | undefined) => {
      const hex = (argb ?? '#ffffffff').replace('#', '');
      return `#${hex.length === 8 ? hex.slice(2) : hex.slice(0, 6)}`;
    };
    const ids = componentIds.filter((id) => doc.part(doc.snapshot.components.get(id)?.linkData ?? '')?.target !== 'CutFace');
    rows.push({
      kind: 'color',
      key: 'color',
      label: 'Colour',
      tip: 'Colour of every selected part (showing the most common one)',
      value: mostCommon(colored.map((c) => hexOf(c.color)))!,
      write: (h) => doc.setComponentAttributes(ids, { color: `#ff${h.slice(1)}` }),
    });
  }
  if (componentIds.length) {
    rows.push(
      mixedSelect(
        'combineMode',
        'Combine',
        COMBINE_MODES.map(([v, label]) => [v, label]),
        components.map((c) => c.combineMode || 'Normal'),
        (v) => setComponents({ combineMode: v }),
        'How each joins what comes before it in the list',
      ),
    );
  }
  out.push({ title: 'Parts', rows });
  if (!componentIds.length) return out;

  out.push({ title: 'Shading', rows: [slider({ key: 'smoothCutoffDegrees', label: 'Smooth cutoff', min: 0, max: 180, def: 0, step: 1, tip: 'Edges sharper than this many degrees stay hard in the shading (0: the default smoothing)' })] });

  if (!roles.has('ImportedModel') && !roles.has('CutFace')) {
    const imageId = mostCommon(components.map((c) => c.colorImageId ?? ''));
    const asset = imageId ? doc.assets.find((a) => a.name === `images/${imageId}.png`) : undefined;
    out.push({
      title: 'Texture',
      rows: [
        {
          kind: 'image',
          key: 'colorImageId',
          data: asset?.data,
          state: asset ? 'set' : imageId ? 'missing' : components.some((c) => c.colorImageId) ? 'missing' : 'none',
          choose: async () => {
            const file = await pickFile('image/*');
            if (!file) return;
            try {
              const id = doc.addAsset('image', await imageToPng(file));
              setComponents({ colorImageId: id });
            } catch {
              setStatus(`${file.name}: not an image this browser can read`, true);
            }
          },
          clear: () => setComponents({ colorImageId: undefined }),
        },
      ],
    });
  }

  if (!special) {
    const kinds = components.map((c) => c.ornament ?? '');
    const rows: Row[] = [
      mixedSelect('ornament', 'Kind', [['', 'None'], ['Knotwork', 'Knotwork'], ['Braid', 'Braid'], ['Diamonds', 'Diamonds'], ['Strands', 'Strands']], kinds, (v) => setComponents({ ornament: v || undefined })),
    ];
    if (new Set(kinds).size === 1 && kinds[0]) {
      const stored = mostCommon(components.map((c) => c.ornamentColor ?? ''));
      rows.push(
        {
          kind: 'color',
          key: 'ornamentColor',
          label: 'Colour',
          tip: 'The colour of the ornament (Auto: a darker tone of each part’s colour)',
          value: stored || '#404040',
          auto: { on: components.every((c) => !c.ornamentColor), set: () => setComponents({ ornamentColor: undefined }) },
          write: (hex) => doc.setComponentAttributes(componentIds, { ornamentColor: hex }),
        },
        slider({ key: 'ornamentScale', label: 'Size', min: 0.005, max: 0.2, def: 0.03, step: 0.001, tip: 'The size of one repeat, in model units' }),
        slider({ key: 'ornamentRelief', label: 'Relief', min: 0, max: 2, def: 1, tip: 'How far the ornament stands out of the surface in the normal map (0: colour only)' }),
      );
    }
    out.push({ title: 'Ornament', rows });
  }
  return out;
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


// The app's shared state for the Vue components. The document, the editors and the
// engine stay plain objects (not reactive: they are large and hot); components follow
// them through revision counters that the controller bumps when they change.

import { reactive, shallowRef } from 'vue';
import { EditorDocument, editLocks } from '../document/document.ts';
import type { SceneEditor } from '../editor/scene-edit.ts';
import type { EditMode, SkeletonView } from '../editor/skeleton-view.ts';
import { Thumbnails } from '../editor/thumbnails.ts';
import { EngineClient } from '../engine/client.ts';
import type { AnimationTypeInfo, RigData } from '../engine/protocol.ts';
import type { Viewer } from '../viewer.ts';

export const state = reactive({
  /** bumped on every document change */
  rev: 0,
  /** bumped when the selection in the skeleton editor changes */
  selRev: 0,
  /** bumped when part thumbnails arrive */
  thumbRev: 0,
  /** bumped when a rigged mesh arrives (the Rig tab's Skinned preview) */
  riggedRev: 0,

  status: 'Starting engine…',
  statusWarn: false,
  stats: { triangles: '–', engine: '–', roundTrip: '–', texture: '–', threads: '–' },

  mode: 'select' as EditMode,
  /** the desktop's X/Y/Z and radius locks (document.ts reads the same object) */
  locks: editLocks,
  wireframe: true,
  wireframeWidth: Number(localStorage.getItem('dust3d.wireframeWidth')) || 1.5,
  texture: true,
  bones: false,
  overlay: localStorage.getItem('dust3d.layout') === 'overlay',
  /** Alt held in the overlay layout: the pointer goes to the 3D view */
  orbit: false,
  sideTab: (['Rig', 'Animation'].includes(localStorage.getItem('dust3d.sideTab') ?? '') ? localStorage.getItem('dust3d.sideTab') : 'Parts') as 'Parts' | 'Rig' | 'Animation',
  partsView: (localStorage.getItem('dust3d.partsView') === 'grid' ? 'grid' : 'list') as 'list' | 'grid',

  examples: [] as string[],
  example: '',
  hasReference: false,
  referenceOpacity: 0.5,
  dropHint: false,
  helpOpen: false,
  agentOpen: false,

  /** the link to the dust3d-web MCP server (src/agent/link.ts) */
  agent: 'off' as 'off' | 'searching' | 'connected',
  agentDetail: '',
  /** the tool an agent is running, if any */
  agentActivity: '',

  animationTypes: {} as Record<string, AnimationTypeInfo>,
  /** the animation being previewed (and edited) */
  previewing: undefined as string | undefined,
  /** the group whose row was clicked last (its parts are selected) */
  activeGroup: undefined as string | undefined,
  /** the bone picked in the Rig tab's tree */
  selectedBone: undefined as string | undefined,
});

/** The open document. Read it through doc() in components, so they follow its changes. */
export const docRef = shallowRef(new EditorDocument());

/** The document, as a reactive dependency of the caller. */
export function doc(): EditorDocument {
  void state.rev;
  return docRef.value;
}

/** The plain objects behind the views; the editors exist once their panes are mounted. */
export const app = {
  engine: new EngineClient(),
  thumbnails: new Thumbnails(),
  skeleton: undefined as SkeletonView | undefined,
  viewer: undefined as Viewer | undefined,
  scene: undefined as SceneEditor | undefined,
  /** the last rigged mesh, kept while an edit is re-rigged */
  rigged: undefined as { positions: Float32Array; rig: RigData } | undefined,
};

// ---------------------------------------------------------------------------------
// Selection (held by the skeleton editor)

export function selectedPartIds(): string[] {
  void state.selRev;
  void state.rev;
  return app.skeleton?.selectedPartIds() ?? [];
}

export function selectedEdgeIds(): string[] {
  void state.selRev;
  void state.rev;
  return [...(app.skeleton?.selectedEdges ?? [])].filter((id) => docRef.value.snapshot.edges.has(id));
}

export function selectParts(partIds: string[], additive: boolean) {
  const parts = new Set(partIds);
  const ids = [...docRef.value.snapshot.nodes.values()].filter((n) => parts.has(n.partId)).map((n) => n.id);
  app.skeleton?.select(ids, [], additive);
}

export function selectEdges(edgeIds: string[]) {
  app.skeleton?.select([], edgeIds);
}

export function setStatus(text: string, warn = false) {
  state.status = text;
  state.statusWarn = warn;
}

/** The parts under a component (a group's, or a part's own). */
export function partsUnder(componentId: string): string[] {
  const d = docRef.value;
  const out: string[] = [];
  const seen = new Set<string>(); // a malformed file's children may form a cycle
  const walk = (id: string) => {
    const component = d.snapshot.components.get(id);
    if (!component || seen.has(id)) return;
    seen.add(id);
    if (component.linkDataType === 'partId' && component.linkData) out.push(component.linkData);
    for (const child of d.childrenOf(id)) walk(child);
  };
  walk(componentId);
  return out;
}

/** The active group, while exactly its parts are selected. */
export function activeGroup(): string | undefined {
  const id = state.activeGroup;
  if (!id || !doc().snapshot.components.has(id)) return undefined;
  const inGroup = new Set(partsUnder(id));
  const selected = selectedPartIds();
  return selected.length === inGroup.size && selected.every((p) => inGroup.has(p)) ? id : undefined;
}

/** Parts numbered in document (creation) order, so a label stays put when the tree changes. */
export function partNumbers(): Map<string, number> {
  let n = 0;
  return new Map([...doc().snapshot.parts.keys()].map((id) => [id, ++n]));
}

/** What the Properties panel shows: the active group, or the one selected part. */
export function optionsTarget(): { partId?: string; componentId?: string; partIds?: string[]; label: string } | undefined {
  const d = doc();
  const group = activeGroup();
  if (group) return { componentId: group, label: d.snapshot.components.get(group)?.name || 'Group' };
  const selected = selectedPartIds();
  if (selected.length > 1) return { partIds: selected, label: `${selected.length} parts selected` };
  if (selected.length !== 1) return undefined;
  const partId = selected[0];
  const part = d.part(partId);
  if (!part) return undefined;
  const componentId = d.componentOfPart(partId);
  return { partId, componentId, label: partLabel(partId) };
}

// ---------------------------------------------------------------------------------
// Part names. The desktop shows a part by its component's name, and keeps an equipment
// slot as a suffix of that name ("vest @armor/2"); a part's own name (older files)
// comes first if it has one. Renaming edits the name before the slot.

/** A component name split into the name and its equipment slot suffix (" @armor/2"). */
function splitSlot(full: string): [string, string] {
  const mark = full.lastIndexOf(' @');
  return mark >= 0 ? [full.slice(0, mark), full.slice(mark)] : [full, ''];
}

/** The part's editable name ('' when it has none and shows as "Part N"). */
export function partName(partId: string): string {
  const d = doc();
  const own = d.part(partId)?.name;
  if (own) return own;
  const componentId = d.componentOfPart(partId);
  return splitSlot((componentId && d.snapshot.components.get(componentId)?.name) || '')[0];
}

/** How a part is shown: its name, or "Part N", with its equipment slot if it has one. */
export function partLabel(partId: string, numbers = partNumbers()): string {
  const d = doc();
  const componentId = d.componentOfPart(partId);
  const slot = d.part(partId)?.name ? '' : splitSlot((componentId && d.snapshot.components.get(componentId)?.name) || '')[1];
  return (partName(partId) || `Part ${numbers.get(partId) ?? 0}`) + slot;
}

/** Renames a part ('' clears its name), as one undo step; keeps its equipment slot. */
export function renamePart(partId: string, name: string) {
  const d = docRef.value;
  name = name.trim();
  if (name === partName(partId)) return;
  const componentId = d.componentOfPart(partId);
  d.edit(() => {
    if (!componentId) return d.setPartAttributes([partId], { name: name || undefined });
    const slot = splitSlot(d.snapshot.components.get(componentId)?.name ?? '')[1];
    // the name lives on the component, as the desktop has it; a part name would hide it
    if (d.part(partId)?.name) d.setPartAttributes([partId], { name: undefined });
    d.setComponentAttributes([componentId], { name: name + slot || undefined });
  });
}

/** Renames a group ('' gives it no name, shown as "Group"). */
export function renameGroup(componentId: string, name: string) {
  const d = docRef.value;
  name = name.trim();
  if (name === (d.snapshot.components.get(componentId)?.name ?? '')) return;
  d.edit(() => d.setComponentAttributes([componentId], { name: name || undefined }));
}

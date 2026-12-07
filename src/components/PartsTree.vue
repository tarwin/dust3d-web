<script setup lang="ts">
// The component tree (the desktop's parts panel): groups and parts with their thumbnails,
// colour, visibility and lock; group, ungroup and reorder. As a list (the whole tree) or,
// as on the desktop, a grid of one group's contents (double-click a group to open it).
import { computed, nextTick, ref, watch } from 'vue';
import { isTrue } from '../document/snapshot.ts';
import { COMBINE_MODES, ROLES } from '../editor/part-options-model.ts';
import { activeGroup, doc, docRef, partLabel, partName, partNumbers, partsUnder, renameGroup, renamePart, selectedPartIds, selectParts, state } from '../app/store.ts';
import NameField from './NameField.vue';
import PartThumb from './PartThumb.vue';

interface GroupRow {
  kind: 'group';
  id: string;
  depth: number;
  name: string;
  /** the name as edited ('' when it has none) */
  editName: string;
  expanded: boolean;
  count: number;
  combine: string;
}
interface PartRow {
  kind: 'part';
  id: string;
  partId: string;
  componentId?: string;
  depth: number;
  name: string;
  /** the name as edited, without an equipment slot ('' when it has none) */
  editName: string;
  /** what it is called without a name */
  fallback: string;
  meta: string;
  role: string;
  color: string;
  combine: string;
  visible: boolean;
  locked: boolean;
  disabled: boolean;
  mirrored: boolean;
}
type Row = GroupRow | PartRow;

const list = ref<HTMLElement>();
const renaming = ref<string>();
/** The group the grid shows ('' for the top level). */
const listing = ref('');

const selected = computed(() => new Set(selectedPartIds()));
const group = computed(() => activeGroup());

/** Dust3D stores colours as #AARRGGBB (QColor::HexArgb). */
function componentColor(argb: string | undefined): string {
  if (!argb) return '#ffffff';
  const hex = argb.replace('#', '');
  return `#${hex.length === 8 ? hex.slice(2) : hex.slice(0, 6)}`;
}

function combineBadge(mode: string | undefined): [string, string] {
  const entry = COMBINE_MODES.find(([value]) => value === mode);
  return [entry?.[2] ?? '', entry && entry[2] ? entry[1] : ''];
}

function groupRow(id: string, depth: number): GroupRow {
  const d = doc();
  const c = d.snapshot.components.get(id)!;
  return { kind: 'group', id, depth, name: c.name || 'Group', editName: c.name ?? '', expanded: isTrue(c.expanded ?? 'true'), count: partsUnder(id).length, combine: c.combineMode ?? '' };
}

function partRow(partId: string, componentId: string | undefined, depth: number, numbers: Map<string, number>): PartRow {
  const d = doc();
  const part = d.part(partId)!;
  const component = componentId ? d.snapshot.components.get(componentId) : undefined;
  let count = 0;
  for (const n of d.snapshot.nodes.values()) if (n.partId === partId) count++;
  const role = part.target && part.target !== 'Model' ? (ROLES.find(([k]) => k === part.target)?.[1] ?? part.target) : '';
  return {
    kind: 'part',
    id: componentId ?? partId,
    partId,
    componentId,
    depth,
    name: partLabel(partId, numbers),
    editName: partName(partId),
    fallback: `Part ${numbers.get(partId) ?? 0}`,
    meta: `${count}${isTrue(part.xMirrored) ? ' · mirrored' : ''}${role ? ` · ${role}` : ''}`,
    role,
    color: componentColor(component?.color),
    combine: component?.combineMode ?? '',
    visible: part.visible !== 'false',
    locked: isTrue(part.locked),
    disabled: isTrue(part.disabled),
    mirrored: isTrue(part.xMirrored),
  };
}

/** The whole tree, in order. */
const treeRows = computed<Row[]>(() => {
  const d = doc();
  const numbers = partNumbers();
  const rows: Row[] = [];
  const seen = new Set<string>(); // a malformed file's children may form a cycle
  const walk = (ids: string[], depth: number) => {
    for (const id of ids) {
      const component = d.snapshot.components.get(id);
      if (!component || seen.has(id)) continue;
      seen.add(id);
      if (d.isGroup(id)) {
        const row = groupRow(id, depth);
        rows.push(row);
        if (row.expanded) walk(d.childrenOf(id), depth + 1);
      } else {
        if (d.part(component.linkData)) rows.push(partRow(component.linkData, id, depth, numbers));
        // a part's component may hold others (older documents)
        walk(d.childrenOf(id), depth + 1);
      }
    }
  };
  walk(d.childrenOf(''), 0);
  // parts outside the tree (should not happen; listed so they stay reachable)
  const listed = new Set([...d.snapshot.components.values()].map((c) => c.linkData));
  for (const partId of d.snapshot.parts.keys()) if (!listed.has(partId)) rows.push(partRow(partId, undefined, 0, numbers));
  return rows;
});

/** The grid: the listed group's contents. */
const gridRows = computed<Row[]>(() => {
  const d = doc();
  const numbers = partNumbers();
  const at = listing.value && d.snapshot.components.has(listing.value) ? listing.value : '';
  const rows: Row[] = [];
  for (const id of d.childrenOf(at)) {
    const component = d.snapshot.components.get(id)!;
    if (d.isGroup(id)) rows.push(groupRow(id, 0));
    else if (d.part(component.linkData)) rows.push(partRow(component.linkData, id, 0, numbers));
  }
  if (!at) {
    const listed = new Set([...d.snapshot.components.values()].map((c) => c.linkData));
    for (const partId of d.snapshot.parts.keys()) if (!listed.has(partId)) rows.push(partRow(partId, undefined, 0, numbers));
  }
  return rows;
});

/** Where the grid is: the groups above it, each a way back up. */
const trail = computed(() => {
  const d = doc();
  const out: { id: string; name: string }[] = [];
  for (let id: string | undefined = listing.value; id; id = d.parentOfComponent(id)) {
    if (out.some((t) => t.id === id) || !d.snapshot.components.has(id)) break;
    out.unshift({ id, name: d.snapshot.components.get(id)?.name || 'Group' });
  }
  return out;
});

// A part picked elsewhere (the canvas) opens its group in the grid, as on the desktop.
watch(
  () => selectedPartIds().slice().sort().join(),
  () => {
    const ids = selectedPartIds();
    if (state.partsView !== 'grid' || ids.length !== 1 || group.value) return;
    const componentId = docRef.value.componentOfPart(ids[0]);
    const parent = componentId ? docRef.value.parentOfComponent(componentId) : undefined;
    if (parent !== undefined) listing.value = parent;
  },
);
watch(docRef, () => (listing.value = ''));

// Keep the selection in view when it changes (not on every edit).
watch(
  () => [state.selRev, state.partsView],
  () => nextTick(() => list.value?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })),
);

// ---------------------------------------------------------------------------------
// toolbar: acts on the active group, else the selected parts' components

const targets = computed(() => {
  const d = doc();
  if (group.value) return [group.value];
  return selectedPartIds()
    .map((id) => d.componentOfPart(id))
    .filter((id): id is string => !!id);
});
const tools = computed(() => {
  const d = doc();
  const single = targets.value.length === 1 ? targets.value[0] : undefined;
  const parentId = single !== undefined ? d.parentOfComponent(single) : undefined;
  const siblings = parentId !== undefined ? d.childrenOf(parentId) : [];
  const at = single ? siblings.indexOf(single) : -1;
  const previous = at > 0 ? siblings[at - 1] : undefined;
  return { single, parentId, at, siblings, previous };
});

function edit(action: () => void) {
  docRef.value.edit(action);
}
/** Components in the order the tree shows them (not the order they were selected in). */
function inTreeOrder(ids: string[]): string[] {
  const order = new Map(treeRows.value.map((r, i) => [r.id, i]));
  return [...ids].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}
function groupSelected() {
  const d = docRef.value;
  edit(() => (state.activeGroup = d.groupComponents(inTreeOrder(targets.value))));
}
function ungroup() {
  const d = docRef.value;
  edit(() => d.ungroupComponent(tools.value.single!));
  state.activeGroup = undefined;
}
function moveBy(delta: number) {
  edit(() => docRef.value.moveComponentBy(tools.value.single!, delta));
}
function moveInto() {
  edit(() => docRef.value.moveComponentTo(tools.value.single!, tools.value.previous!));
}
function moveOut() {
  const d = docRef.value;
  const { single, parentId } = tools.value;
  edit(() => d.moveComponentTo(single!, d.parentOfComponent(parentId!) ?? '', parentId));
}

// ---------------------------------------------------------------------------------
// rows

/** The row a plain or ⌘-click picked last: where a ⇧-click range starts. */
const anchor = ref<string>();

const rowParts = (row: Row) => (row.kind === 'group' ? partsUnder(row.id) : [row.partId]);

/**
 * Selects as lists do: a click picks the row, ⌘/Ctrl-click adds or removes it, and
 * ⇧-click picks every row from the last one clicked to this one (⇧⌘ adds the range).
 * A group's row picks the parts in it; a group picked alone shows its options.
 */
function clickRow(row: Row, e: MouseEvent) {
  const rows = state.partsView === 'grid' ? gridRows.value : treeRows.value;
  const toggle = e.metaKey || e.ctrlKey;
  const from = e.shiftKey && anchor.value ? rows.findIndex((r) => r.id === anchor.value) : -1;
  const to = rows.indexOf(row);
  if (from >= 0 && to >= 0) {
    const [lo, hi] = from < to ? [from, to] : [to, from];
    state.activeGroup = undefined;
    selectParts(rows.slice(lo, hi + 1).flatMap(rowParts), toggle);
    return;
  }
  anchor.value = row.id;
  const parts = rowParts(row);
  if (toggle) {
    state.activeGroup = undefined;
    const now = selectedPartIds();
    const allIn = parts.length > 0 && parts.every((p) => now.includes(p));
    if (allIn) selectParts(now.filter((p) => !parts.includes(p)), false);
    else selectParts(parts, true);
    return;
  }
  state.activeGroup = row.kind === 'group' ? row.id : undefined;
  selectParts(parts, false);
}
// ---------------------------------------------------------------------------------
// drag and drop: rows (or tiles) move before or after another, or into a group

type Where = 'before' | 'after' | 'into';
/** the components being dragged */
let dragged: string[] = [];
/** where they would land: by a row ('' with 'into': the end of the top level) */
const dropAt = ref<{ id: string; where: Where }>();

function dragStart(row: Row, e: DragEvent) {
  if (row.kind === 'part' && !row.componentId) return e.preventDefault();
  // the selection, if the row is in it; else the row alone
  dragged = isSelected(row) ? inTreeOrder(targets.value) : [row.id];
  e.dataTransfer!.effectAllowed = 'move';
  e.dataTransfer!.setData('application/x-dust3d-components', dragged.join(','));
}

/** The group the components would go into, and before which of its children. */
function destination(at: { id: string; where: Where }): { parent: string; before?: string } {
  const d = docRef.value;
  if (at.where === 'into') return { parent: at.id };
  const parent = d.parentOfComponent(at.id) ?? '';
  if (at.where === 'before') return { parent, before: at.id };
  const siblings = d.childrenOf(parent);
  return { parent, before: siblings[siblings.indexOf(at.id) + 1] };
}

function dragOver(row: Row | undefined, e: DragEvent, grid = false) {
  if (!dragged.length) return;
  e.stopPropagation();
  let at: { id: string; where: Where };
  if (!row) at = { id: listing.value && state.partsView === 'grid' ? listing.value : '', where: 'into' };
  else {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // across a tile in the grid, down a row in the list; a group takes the middle
    const f = grid ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height;
    const edge = row.kind === 'group' ? 0.25 : 0.5;
    at = { id: row.id, where: f < edge ? 'before' : f > 1 - edge ? 'after' : 'into' };
    if (row.kind === 'part' && !row.componentId) return;
  }
  const { parent } = destination(at);
  if (dragged.some((id) => docRef.value.isWithin(parent, id) || (at.where !== 'into' && at.id === id && dragged.length === 1))) {
    dropAt.value = undefined;
    return;
  }
  e.preventDefault();
  e.dataTransfer!.dropEffect = 'move';
  dropAt.value = at;
}

/** Over a breadcrumb: into that group ('' the top level). */
function dragOverCrumb(id: string, e: DragEvent) {
  if (!dragged.length || dragged.some((m) => docRef.value.isWithin(id, m))) return;
  e.preventDefault();
  e.stopPropagation();
  dropAt.value = { id, where: 'into' };
}

function dropHere(e: DragEvent) {
  e.preventDefault();
  e.stopPropagation();
  const at = dropAt.value;
  const ids = dragged;
  dragEnd();
  if (!at || !ids.length) return;
  const { parent, before } = destination(at);
  edit(() => docRef.value.moveComponents(ids, parent, before));
}

function dragEnd() {
  dragged = [];
  dropAt.value = undefined;
}

const dropClass = (id: string) => (dropAt.value?.id === id ? `drop-${dropAt.value.where}` : '');

function toggleExpanded(row: GroupRow) {
  // a view setting (saved with the document, as the desktop does), not an undo step
  edit(() => docRef.value.setComponentAttributes([row.id], { expanded: row.expanded ? 'false' : 'true' }));
}
function setPart(partId: string, attrs: Record<string, string>) {
  edit(() => docRef.value.setPartAttributes([partId], attrs));
}
// Solo: ⌘- or ⌥-click an eye shows only that part (or the selection it is in);
// again restores what was showing before.
let soloed: { parts: Set<string>; hiddenBefore: Set<string> } | undefined;

function clickEye(row: PartRow, e: MouseEvent) {
  if (!e.metaKey && !e.ctrlKey && !e.altKey) return setPart(row.partId, { visible: row.visible ? 'false' : 'true' });
  const d = docRef.value;
  const all = [...d.snapshot.parts.keys()];
  const showing = new Set(all.filter((id) => d.isPartVisible(id)));
  const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((id) => b.has(id));
  if (soloed && soloed.parts.has(row.partId) && sameSet(showing, soloed.parts)) {
    // un-solo: back to how it was
    const hiddenBefore = soloed.hiddenBefore;
    soloed = undefined;
    edit(() => {
      d.setPartAttributes(all.filter((id) => !hiddenBefore.has(id)), { visible: 'true' });
      d.setPartAttributes(all.filter((id) => hiddenBefore.has(id)), { visible: 'false' });
    });
    return;
  }
  const parts = new Set(selected.value.has(row.partId) ? selected.value : [row.partId]);
  // a second solo keeps the visibility from before the first
  const hiddenBefore = soloed && sameSet(showing, soloed.parts) ? soloed.hiddenBefore : new Set(all.filter((id) => !showing.has(id)));
  soloed = { parts, hiddenBefore };
  edit(() => {
    d.setPartAttributes([...parts], { visible: 'true' });
    d.setPartAttributes(all.filter((id) => !parts.has(id)), { visible: 'false' });
  });
}
watch(docRef, () => (soloed = undefined));

function pickColor(row: PartRow, e: Event) {
  if (!row.componentId) return;
  const value = (e.target as HTMLInputElement).value;
  // live while picking, one undo step per pick
  docRef.value.beginGesture();
  edit(() => docRef.value.setComponentAttributes([row.componentId!], { color: `#ff${value.slice(1)}` }));
}
function startRename(id: string) {
  renaming.value = id;
}
function commitRename(row: Row, name: string) {
  renaming.value = undefined;
  if (row.kind === 'group') renameGroup(row.id, name);
  else renamePart(row.partId, name);
}
function openGroup(id: string) {
  listing.value = id;
}

const isSelected = (row: Row) => (row.kind === 'group' ? group.value === row.id : selected.value.has(row.partId) && !group.value);
</script>

<template>
  <div class="tree-tools">
    <button type="button" class="tool-icon" title="Group: put the selected parts (or group) into a new group" aria-label="Group" :disabled="!targets.length" @click="groupSelected">
      <!-- a folder with a plus -->
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 4.5v8a1 1 0 001 1h11a1 1 0 001-1V6a1 1 0 00-1-1H8L6.5 3h-4a1 1 0 00-1 1.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" /><path d="M8 7.2v4.6M5.7 9.5h4.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
    </button>
    <button type="button" class="tool-icon" title="Ungroup: replace the group with what it holds" aria-label="Ungroup" :disabled="!tools.single || !doc().isGroup(tools.single)" @click="ungroup">
      <!-- a folder with its contents coming out -->
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1.5 4.5v8a1 1 0 001 1h11a1 1 0 001-1V6a1 1 0 00-1-1H8L6.5 3h-4a1 1 0 00-1 1.5z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-dasharray="2.2 1.6" /><path d="M8 12V7.4M5.8 9.4L8 7.2l2.2 2.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
    <button type="button" title="Move up" :disabled="tools.at <= 0" @click="moveBy(-1)">↑</button>
    <button type="button" title="Move down" :disabled="tools.at < 0 || tools.at >= tools.siblings.length - 1" @click="moveBy(1)">↓</button>
    <button type="button" title="Into the group above" :disabled="!tools.previous || !doc().isGroup(tools.previous)" @click="moveInto">→</button>
    <button type="button" title="Out of its group" :disabled="!tools.parentId" @click="moveOut">←</button>
  </div>

  <!-- list: the whole tree -->
  <ul
    v-if="state.partsView === 'list'"
    ref="list"
    class="parts-list"
    :class="{ 'drop-root': dropAt?.id === '' }"
    role="tree"
    aria-label="Parts"
    @dragover="dragOver(undefined, $event)"
    @dragleave.self="dropAt = undefined"
    @drop="dropHere"
  >
    <template v-for="row in treeRows" :key="row.id">
      <li
        v-if="row.kind === 'group'"
        class="part-row group-row"
        :class="[{ selected: isSelected(row) }, dropClass(row.id)]"
        role="treeitem"
        :aria-expanded="row.expanded"
        :draggable="renaming !== row.id"
        @dragstart="dragStart(row, $event)"
        @dragover="dragOver(row, $event)"
        @drop="dropHere"
        @dragend="dragEnd"
      >
        <div class="part-head" :style="{ paddingLeft: `${6 + row.depth * 14}px` }" @click="clickRow(row, $event)">
          <button type="button" class="icon caret" :title="row.expanded ? 'Collapse' : 'Expand'" @click.stop="toggleExpanded(row)">{{ row.expanded ? '▾' : '▸' }}</button>
          <PartThumb :component-id="row.id" :size="24" />
          <NameField v-if="renaming === row.id" :value="row.editName" placeholder="Group" @commit="commitRename(row, $event)" @cancel="renaming = undefined" />
          <span v-else class="part-name" title="Double-click to rename" @dblclick.stop="startRename(row.id)">{{ row.name }}</span>
          <span class="part-meta">{{ row.count }} parts</span>
          <span class="combine-badge" :title="combineBadge(row.combine)[1]">{{ combineBadge(row.combine)[0] }}</span>
        </div>
      </li>
      <li
        v-else
        class="part-row"
        :class="[{ selected: isSelected(row), 'hidden-part': !row.visible }, dropClass(row.id)]"
        role="treeitem"
        :draggable="renaming !== row.id && !!row.componentId"
        @dragstart="dragStart(row, $event)"
        @dragover="dragOver(row, $event)"
        @drop="dropHere"
        @dragend="dragEnd"
      >
        <div class="part-head" :style="{ paddingLeft: `${6 + row.depth * 14}px` }" @click="clickRow(row, $event)">
          <PartThumb :component-id="row.componentId" :part-id="row.partId" :size="24" />
          <input type="color" class="swatch" title="Colour" :value="row.color" @click.stop @input="pickColor(row, $event)" @change="docRef.endGesture()" />
          <NameField v-if="renaming === row.id" :value="row.editName" :placeholder="row.fallback" @commit="commitRename(row, $event)" @cancel="renaming = undefined" />
          <span v-else class="part-name" title="Double-click to rename" @dblclick.stop="startRename(row.id)">{{ row.name }}</span>
          <span class="part-meta">{{ row.meta }}</span>
          <span class="combine-badge" :title="combineBadge(row.combine)[1]">{{ combineBadge(row.combine)[0] }}</span>
          <button
            type="button"
            class="icon"
            :title="`${row.visible ? 'Hide (H)' : 'Show (H)'}. ⌘- or ⌥-click: show only this (again: show the rest)`"
            :aria-label="row.visible ? 'Hide (H)' : 'Show (H)'"
            @click.stop="clickEye(row, $event)"
          >
            <svg v-if="row.visible" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4" /><circle cx="8" cy="8" r="2.2" fill="currentColor" /></svg>
            <svg v-else viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45" /><path d="M2 14L14 2" stroke="currentColor" stroke-width="1.4" /></svg>
          </button>
          <button type="button" class="icon" :class="{ on: row.locked }" :title="row.locked ? 'Unlock (L)' : 'Lock (L)'" :aria-label="row.locked ? 'Unlock (L)' : 'Lock (L)'" @click.stop="setPart(row.partId, { locked: row.locked ? 'false' : 'true' })">
            <svg v-if="row.locked" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5 7V5a3 3 0 016 0v2" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
            <svg v-else viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45" /><path d="M5 7V5a3 3 0 015.6-1.5" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45" /></svg>
          </button>
        </div>
      </li>
    </template>
    <li v-if="!treeRows.length" class="parts-empty">No parts yet. Press A and click in the canvas to start one.</li>
  </ul>

  <!-- grid: one group's contents, as on the desktop -->
  <ul
    v-else
    ref="list"
    class="parts-list grid"
    :class="{ 'drop-root': dropAt && dropAt.where === 'into' && dropAt.id === listing }"
    aria-label="Parts"
    @dragover="dragOver(undefined, $event)"
    @dragleave.self="dropAt = undefined"
    @drop="dropHere"
  >
    <li v-if="trail.length" class="grid-trail">
      <button type="button" class="crumb" :class="{ 'drop-into': dropAt?.id === '' }" title="The top level (drop here to move to it)" @click="listing = ''" @dragover="dragOverCrumb('', $event)" @drop="dropHere">All</button>
      <template v-for="t in trail" :key="t.id"> › <button type="button" class="crumb" :class="{ 'drop-into': dropAt?.id === t.id && t.id !== listing }" title="Open this group (drop here to move into it)" @click="listing = t.id" @dragover="dragOverCrumb(t.id, $event)" @drop="dropHere">{{ t.name }}</button></template>
    </li>
    <template v-for="row in gridRows" :key="row.id">
      <li
        v-if="row.kind === 'group'"
        class="part-tile group-tile"
        :class="[{ selected: isSelected(row) }, dropClass(row.id)]"
        title="Double-click to open; double-click its name to rename it. Drop on it to move into it"
        :draggable="renaming !== row.id"
        @click="clickRow(row, $event)"
        @dblclick="openGroup(row.id)"
        @dragstart="dragStart(row, $event)"
        @dragover="dragOver(row, $event, true)"
        @drop="dropHere"
        @dragend="dragEnd"
      >
        <PartThumb :component-id="row.id" :size="64" />
        <NameField v-if="renaming === row.id" :value="row.editName" placeholder="Group" @commit="commitRename(row, $event)" @cancel="renaming = undefined" />
        <span v-else class="tile-name" title="Double-click to rename" @dblclick.stop="startRename(row.id)">{{ row.name }}</span>
        <span class="tile-badge" title="Parts in the group">{{ row.count }}</span>
      </li>
      <li
        v-else
        class="part-tile"
        :class="[{ selected: isSelected(row), 'hidden-part': !row.visible, 'disabled-part': row.disabled }, dropClass(row.id)]"
        :draggable="renaming !== row.id && !!row.componentId"
        :title="[row.name, row.role, row.mirrored ? 'mirrored' : '', row.visible ? '' : 'hidden', row.locked ? 'locked' : ''].filter(Boolean).join(' · ')"
        @click="clickRow(row, $event)"
        @dragstart="dragStart(row, $event)"
        @dragover="dragOver(row, $event, true)"
        @drop="dropHere"
        @dragend="dragEnd"
      >
        <PartThumb :component-id="row.componentId" :part-id="row.partId" :size="64" />
        <NameField v-if="renaming === row.id" :value="row.editName" :placeholder="row.fallback" @commit="commitRename(row, $event)" @cancel="renaming = undefined" />
        <span v-else class="tile-name" title="Double-click to rename" @dblclick.stop="startRename(row.id)">{{ row.name }}</span>
        <span class="tile-flags">
          <svg v-if="!row.visible" viewBox="0 0 16 16" aria-hidden="true"><path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".45" /><path d="M2 14L14 2" stroke="currentColor" stroke-width="1.4" /></svg>
          <svg v-if="row.locked" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" /><path d="M5 7V5a3 3 0 016 0v2" fill="none" stroke="currentColor" stroke-width="1.4" /></svg>
        </span>
        <span v-if="row.role" class="tile-role">{{ row.role }}</span>
      </li>
    </template>
    <li v-if="!gridRows.length" class="parts-empty">No parts yet. Press A and click in the canvas to start one.</li>
  </ul>
</template>

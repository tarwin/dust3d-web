<script setup lang="ts">
// The Rig tab (the desktop's bone panel): the rig type, the bone tree with edge
// assignment, and the Template and Skinned previews. Animations have their own tab.
import { computed, markRaw, ref, watch, watchEffect } from 'vue';
import { isTrue } from '../document/snapshot.ts';
import { MiniView, skinnedObjects, templateObjects } from '../editor/bone-views.ts';
import { rigTemplates } from '../rig-templates.ts';
import { app, doc, docRef, selectedEdgeIds, selectEdges, state } from '../app/store.ts';
import { assignSelectedEdges } from '../app/controller.ts';
import MiniViewHost from './MiniViewHost.vue';

const rigType = computed(() => doc().snapshot.canvas.rigType || 'None');
const template = computed(() => rigTemplates.get(rigType.value));
const edges = computed(() => selectedEdgeIds());

function setCanvas(attrs: Record<string, string | undefined>) {
  const d = docRef.value;
  d.edit(() => d.setCanvasAttributes(attrs));
}

// ---------------------------------------------------------------------------------
// bones

// edges picked on the canvas that all belong to one bone pick that bone
watch(
  () => edges.value.join(),
  () => {
    const names = new Set(edges.value.map((id) => docRef.value.snapshot.edges.get(id)!.boneName ?? ''));
    if (names.size === 1 && [...names][0]) state.selectedBone = [...names][0];
  },
);
watch(template, (t) => {
  if (state.selectedBone && !t?.bones.some((b) => b.name === state.selectedBone)) state.selectedBone = undefined;
});

const assignment = computed(() => {
  const d = doc();
  // edges per bone; cut faces are profiles, not limbs
  const counts = new Map<string, number>();
  let total = 0;
  const unassigned: string[] = [];
  for (const [id, edge] of d.snapshot.edges) {
    if (d.part(edge.partId)?.target === 'CutFace') continue;
    total++;
    if (edge.boneName) counts.set(edge.boneName, (counts.get(edge.boneName) ?? 0) + 1);
    else unassigned.push(id);
  }
  return { counts, total, assigned: total - unassigned.length, unassigned };
});

const boneRows = computed(() => {
  const t = template.value;
  if (!t) return [];
  const depth = new Map<string, number>();
  for (const b of t.bones) depth.set(b.name, b.parent ? (depth.get(b.parent) ?? 0) + 1 : 0);
  return t.bones.map((b) => ({ name: b.name, depth: depth.get(b.name) ?? 0, count: assignment.value.counts.get(b.name) ?? 0 }));
});

function selectBoneEdges(bone: string) {
  selectEdges([...docRef.value.snapshot.edges].filter(([, e]) => e.boneName === bone).map(([id]) => id));
}

/** A bone and every bone below it. */
function chainOf(name: string): string[] {
  const out = [name];
  for (const b of template.value?.bones ?? []) if (out.includes(b.parent)) out.push(b.name);
  return out;
}

function clearBones(names: string[]) {
  const d = docRef.value;
  const set = new Set(names);
  const ids = [...d.snapshot.edges].filter(([, e]) => e.boneName && set.has(e.boneName)).map(([id]) => id);
  if (ids.length) d.edit(() => d.setEdgeAttributes(ids, { boneName: undefined }));
}

const menu = ref<{ x: number; y: number; bone: string }>();
function openMenu(bone: string, e: MouseEvent) {
  state.selectedBone = bone;
  menu.value = { x: e.clientX, y: e.clientY, bone };
  const close = (event: Event) => {
    if ((event.target as Element | null)?.closest?.('.context-menu')) return;
    menu.value = undefined;
    window.removeEventListener('pointerdown', close, true);
    window.removeEventListener('keydown', close, true);
  };
  window.addEventListener('pointerdown', close, true);
  window.addEventListener('keydown', close, true);
}
function menuAction(action: () => void) {
  menu.value = undefined;
  action();
}

// previews (rebuilt only when what they show changes)
const templateView = markRaw(new MiniView('bone-view'));
const skinnedView = markRaw(new MiniView('bone-view'));
const hasRigged = ref(false);
watchEffect(() => {
  if (template.value) templateView.show(templateObjects(template.value, state.selectedBone));
});
watchEffect(() => {
  void state.riggedRev;
  const rigged = app.rigged;
  hasRigged.value = !!rigged;
  if (rigged) skinnedView.show(skinnedObjects(rigged.positions, rigged.rig, state.selectedBone));
});
</script>

<template>
  <div class="rig-row">
    <label>Type</label>
    <select :value="rigType" title="The skeleton the model is rigged with" @change="setCanvas({ rigType: ($event.target as HTMLSelectElement).value === 'None' ? undefined : ($event.target as HTMLSelectElement).value })">
      <option value="None">None</option>
      <option v-for="t in rigTemplates.keys()" :key="t" :value="t">{{ t }}</option>
    </select>
  </div>
  <template v-if="template">
    <p class="rig-hint">{{ template.description }}</p>
    <label v-if="rigType === 'Biped'" class="toggle rig-row">
      <input type="checkbox" :checked="isTrue(doc().snapshot.canvas.headHasEyelids)" @change="setCanvas({ headHasEyelids: ($event.target as HTMLInputElement).checked ? 'true' : undefined })" />
      Head has eyelids
    </label>

    <ul class="bone-tree" role="listbox" aria-label="Bones">
      <li
        v-for="bone in boneRows"
        :key="bone.name"
        class="bone-row"
        :class="{ none: !bone.count, selected: bone.name === state.selectedBone }"
        role="option"
        :aria-selected="bone.name === state.selectedBone"
        :style="{ paddingLeft: `${6 + bone.depth * 12}px` }"
        title="Right-click to clear assignments"
        @click="state.selectedBone = bone.name"
        @dblclick="selectBoneEdges(bone.name)"
        @contextmenu.prevent="openMenu(bone.name, $event)"
      >
        <span class="bone-name">{{ bone.name }}</span>
        <span class="bone-count">{{ bone.count ? `(${bone.count})` : '(none)' }}</span>
      </li>
    </ul>
    <div v-if="assignment.assigned < assignment.total" class="assign-progress-row">
      <button type="button" class="assign-progress" :title="`${assignment.assigned}/${assignment.total} edges assigned. Click to select the unassigned edges.`" @click="selectEdges(assignment.unassigned)">
        <span class="assign-progress-fill" :style="{ width: `${(100 * assignment.assigned) / assignment.total}%` }" />
      </button>
      <span class="part-meta">{{ assignment.assigned }}/{{ assignment.total }}</span>
    </div>
    <div class="bone-buttons">
      <button type="button" title="Assign the edges selected on the canvas to the bone picked above" :disabled="!state.selectedBone || !edges.length" @click="assignSelectedEdges()">Assign selected edges (Enter)</button>
      <button type="button" title="Select every edge assigned to the bone picked above (or double-click it)" :disabled="!state.selectedBone" @click="selectBoneEdges(state.selectedBone!)">Select bone edges</button>
    </div>

    <h3 class="bone-view-title">Template</h3>
    <MiniViewHost :view="templateView" />
    <h3 class="bone-view-title">Skinned</h3>
    <MiniViewHost v-show="hasRigged" :view="skinnedView" />
    <p v-if="hasRigged" class="rig-hint">Red: moved fully by the picked bone; blue: partly; grey: not at all.</p>
    <p v-else class="rig-hint">Shown once the model is rigged: assign bones to edges (Texture or an animation rigs it).</p>
  </template>

  <Teleport to="body">
    <div v-if="menu" class="context-menu" role="menu" :style="{ left: `${menu.x}px`, top: `${menu.y}px` }">
      <button type="button" role="menuitem" @click="menuAction(() => clearBones([menu!.bone]))">Clear assignments</button>
      <button type="button" role="menuitem" @click="menuAction(() => clearBones(chainOf(menu!.bone)))">Clear chain assignments</button>
    </div>
  </Teleport>
</template>

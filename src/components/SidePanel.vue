<script setup lang="ts">
// The right column: Parts (the tree, with the selection's properties under it) and Rig.
import { onMounted, ref } from 'vue';
import { splitter } from '../splitter.ts';
import { state } from '../app/store.ts';
import PartOptions from './PartOptions.vue';
import PartsTree from './PartsTree.vue';
import AnimationPanel from './AnimationPanel.vue';
import RigPanel from './RigPanel.vue';

const page = ref<HTMLElement>();
const tree = ref<HTMLElement>();
const handle = ref<HTMLElement>();
const treeSize = ref<number>();

onMounted(() => {
  splitter(handle.value!, {
    axis: 'y',
    key: 'dust3d.size.tree',
    direction: 1,
    min: 90,
    max: () => page.value!.clientHeight - 120,
    current: () => tree.value!.offsetHeight,
    apply: (size) => (treeSize.value = size),
  });
});

// either button switches between the two (the bar marks the one showing)
const views = [
  ['list', '☰', 'List: the whole tree. Click to switch between list and grid'],
  ['grid', '▦', 'Grid: thumbnails of one group at a time, as on the desktop (double-click a group to open it). Click to switch between list and grid'],
] as const;
</script>

<template>
  <div class="side-tabs top-tabs" :class="{ 'on-parts': state.sideTab === 'Parts' }" role="tablist">
    <button v-for="tab in ['Parts', 'Rig', 'Animation'] as const" :key="tab" type="button" role="tab" :aria-selected="state.sideTab === tab" @click="state.sideTab = tab">{{ tab }}</button>
    <span class="view-toggle segmented">
      <button v-for="[view, label, title] in views" :key="view" type="button" :title="title" :aria-pressed="state.partsView === view" @click="state.partsView = state.partsView === 'list' ? 'grid' : 'list'">{{ label }}</button>
    </span>
  </div>
  <section v-show="state.sideTab === 'Parts'" ref="page" class="side-page parts-page" role="tabpanel">
    <div ref="tree" class="tree-container" :style="treeSize ? { flex: `0 0 ${treeSize}px` } : {}">
      <PartsTree />
    </div>
    <div ref="handle" class="splitter splitter-y" role="separator" title="Drag to resize; double-click to reset" />
    <section class="side-panel" aria-label="Properties">
      <PartOptions />
    </section>
  </section>
  <section v-show="state.sideTab === 'Rig'" class="side-page side-panel rig-panel" role="tabpanel">
    <RigPanel />
  </section>
  <section v-show="state.sideTab === 'Animation'" class="side-page side-panel rig-panel" role="tabpanel">
    <AnimationPanel />
  </section>
</template>

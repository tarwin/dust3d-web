<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { pickFile } from './files.ts';
import { splitter } from './splitter.ts';
import { doc, docRef, state } from './app/store.ts';
import { chooseFile, exportGlb, newDocument, openExample, removeReference, save, setMode, setReferenceFrom, start, toggleLock } from './app/controller.ts';
import AgentDialog from './components/AgentDialog.vue';
import HelpDialog from './components/HelpDialog.vue';
import SidePanel from './components/SidePanel.vue';

const workspace = ref<HTMLElement>();
const skeletonPane = ref<HTMLElement>();
const skeletonHost = ref<HTMLElement>();
const viewport = ref<HTMLElement>();
const viewportHost = ref<HTMLElement>();
const partsPane = ref<HTMLElement>();
const splitSkeleton = ref<HTMLElement>();
const splitParts = ref<HTMLElement>();
const skeletonWidth = ref<number>();
const partsWidth = ref<number>();

const title = computed(() => `${doc().name}${doc().modified ? ' •' : ''}`);
const locks = [
  ['x', 'X', 'Lock X: moving nodes leaves their x alone (X)'],
  ['y', 'Y', 'Lock Y: moving nodes leaves their y alone (Y)'],
  ['z', 'Z', 'Lock Z: moving nodes leaves their z alone (Z)'],
] as const;

async function chooseReference() {
  const file = await pickFile('image/*');
  if (file) void setReferenceFrom(file);
}

onMounted(() => {
  const toolstripWidth = () => workspace.value!.querySelector<HTMLElement>('.toolstrip')!.offsetWidth;
  splitter(splitSkeleton.value!, {
    axis: 'x',
    key: 'dust3d.size.skeleton',
    direction: 1,
    min: 220,
    max: () => workspace.value!.clientWidth - toolstripWidth() - partsPane.value!.offsetWidth - 220,
    current: () => skeletonPane.value!.offsetWidth,
    apply: (size) => (skeletonWidth.value = size),
  });
  splitter(splitParts.value!, {
    axis: 'x',
    key: 'dust3d.size.parts',
    direction: -1,
    min: 200,
    max: () => Math.max(200, Math.min(640, workspace.value!.clientWidth / 2)),
    current: () => partsPane.value!.offsetWidth,
    apply: (size) => (partsWidth.value = size),
  });
  void start({ skeleton: skeletonHost.value!, viewport: viewportHost.value! });
});
</script>

<template>
  <header class="bar">
    <span class="brand">Dust3D <em>web</em></span>
    <div class="group" role="group" aria-label="File">
      <button type="button" title="New document" @click="newDocument">New</button>
      <button type="button" title="Open a .ds3 file (⌘O)" @click="chooseFile">Open…</button>
      <button type="button" title="Download as .ds3 (⌘S)" @click="save">Save</button>
      <button type="button" title="Download the mesh as glTF binary (.glb)" @click="exportGlb()">Export .glb</button>
    </div>
    <div class="group" role="group" aria-label="History">
      <button type="button" title="Undo (⌘Z)" :disabled="!doc().canUndo" @click="docRef.undo()">Undo</button>
      <button type="button" title="Redo (⇧⌘Z)" :disabled="!doc().canRedo" @click="docRef.redo()">Redo</button>
    </div>
    <label class="field">
      <span>Example</span>
      <select :value="state.example" @change="openExample(($event.target as HTMLSelectElement).value)">
        <option v-if="!state.examples.length" value="">Loading…</option>
        <template v-else>
          <option value="">Choose…</option>
          <option v-for="path in state.examples" :key="path" :value="path">{{ path.replace(/\.ds3$/, '') }}</option>
        </template>
      </select>
    </label>
    <span class="spacer" />
    <span class="doc-title">{{ title }}</span>
    <button
      type="button"
      class="agent-toggle"
      :class="[`agent-${state.agent}`, { 'agent-busy': state.agentActivity }]"
      aria-haspopup="dialog"
      :title="state.agent === 'off' ? 'Agent link (off): let an AI agent build models here' : `Agent link: ${state.agentActivity ? `running ${state.agentActivity}` : state.agentDetail}`"
      @click="state.agentOpen = true"
    >
      <span class="agent-dot" aria-hidden="true" /> Agent
    </button>
    <button type="button" title="Keyboard and mouse (?)" aria-label="Help" @click="state.helpOpen = true">?</button>
  </header>

  <main
    ref="workspace"
    class="workspace"
    :class="{ overlay: state.overlay, orbit: state.overlay && state.orbit }"
    :style="{ '--skeleton-width': skeletonWidth ? `${skeletonWidth}px` : undefined, '--parts-width': partsWidth ? `${partsWidth}px` : undefined }"
  >
    <nav class="toolstrip" aria-label="Tools">
      <div role="radiogroup" aria-label="Edit mode">
        <button type="button" role="radio" :aria-checked="state.mode === 'add'" title="Add nodes (A)" aria-label="Add mode" @click="setMode('add')">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 2v12M2 8h12" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" /></svg>
        </button>
        <button type="button" role="radio" :aria-checked="state.mode === 'select'" title="Select and move (S)" aria-label="Select mode" @click="setMode('select')">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 1.5v12l3.2-3 2.1 4.6 2-.9-2.1-4.5 4.3-.2z" fill="currentColor" /></svg>
        </button>
      </div>
      <span class="tool-sep" />
      <button v-for="[lock, label, tip] in locks" :key="lock" type="button" class="axis-lock" :class="`axis-${lock}`" :aria-pressed="state.locks[lock]" :title="tip" @click="toggleLock(lock)">{{ label }}</button>
      <button type="button" class="axis-lock" :aria-pressed="state.locks.radius" title="Lock radius: wheel and [ ] leave node sizes alone" aria-label="Lock radius" @click="toggleLock('radius')">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.5" /><circle cx="8" cy="8" r="1.4" fill="currentColor" /></svg>
      </button>
      <span class="tool-sep" />
      <button
        type="button"
        :aria-pressed="state.overlay"
        title="Overlay: draw the skeleton over the 3D view, as the desktop does (hold Alt to orbit the model). Off: side by side."
        aria-label="Overlay layout"
        @click="state.overlay = !state.overlay"
      >
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4" /><path class="split-line" d="M8 2.5v11" stroke="currentColor" stroke-width="1.4" /></svg>
      </button>
    </nav>

    <section ref="skeletonPane" class="pane skeleton-pane" aria-label="Skeleton editor">
      <!-- the 2D editor's canvas goes here (skeleton-view.ts) -->
      <div ref="skeletonHost" class="view-host" />
      <div v-show="state.dropHint" class="drop-hint">Drop a .ds3 file to open it</div>
      <div class="viewport-tools reference-tools">
        <button type="button" title="A turnaround image to model over: front view on the left, side view on the right" @click="chooseReference">Reference…</button>
        <template v-if="state.hasReference">
          <input v-model.number="state.referenceOpacity" type="range" min="0" max="1" step="0.05" title="Reference image opacity" />
          <button type="button" class="icon" title="Remove the reference image" @click="removeReference">×</button>
        </template>
      </div>
    </section>
    <div id="split-skeleton" ref="splitSkeleton" class="splitter splitter-x" role="separator" aria-orientation="vertical" title="Drag to resize; double-click to reset" />

    <section ref="viewport" class="pane viewport" aria-label="3D preview">
      <!-- the 3D view's canvas goes here (viewer.ts) -->
      <div ref="viewportHost" class="view-host" />
      <div class="viewport-tools">
        <label class="toggle"><input v-model="state.wireframe" type="checkbox" /> Wireframe <kbd>W</kbd></label>
        <input v-model.number="state.wireframeWidth" class="line-width" type="range" min="0.5" max="4" step="0.25" title="Wireframe line width" aria-label="Wireframe line width" />
        <label class="toggle" title="UV-map and texture the model after each change, as the desktop app does"><input v-model="state.texture" type="checkbox" /> Texture <kbd>T</kbd></label>
        <label class="toggle" title="Show the rig's bones"><input v-model="state.bones" type="checkbox" /> Bones</label>
      </div>
      <aside class="stats" aria-live="polite">
        <div class="status" :class="{ warn: state.statusWarn }">{{ state.status }}</div>
        <dl>
          <dt>Triangles</dt><dd>{{ state.stats.triangles }}</dd>
          <dt>Core</dt><dd>{{ state.stats.engine }}</dd>
          <dt>Round trip</dt><dd>{{ state.stats.roundTrip }}</dd>
          <dt>Texture</dt><dd>{{ state.stats.texture }}</dd>
          <dt>Threads</dt><dd>{{ state.stats.threads }}</dd>
        </dl>
      </aside>
    </section>
    <div id="split-parts" ref="splitParts" class="splitter splitter-x" role="separator" aria-orientation="vertical" title="Drag to resize; double-click to reset" />

    <aside ref="partsPane" class="pane parts-pane" aria-label="Parts and rig">
      <SidePanel />
    </aside>
  </main>

  <HelpDialog />
  <AgentDialog />
</template>

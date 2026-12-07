<script setup lang="ts">
// The Animation tab (the desktop's animation panel): the animations, played on the
// model as they are edited, with their parameters (the ranges the desktop's sliders
// offer), and new ones for the rig type.
import { computed, ref, watch } from 'vue';
import { formatNumber } from '../document/snapshot.ts';
import { app, doc, docRef, state } from '../app/store.ts';
import { exportGlb, preview } from '../app/controller.ts';

const rigType = computed(() => doc().snapshot.canvas.rigType || 'None');
/** the model has a rig to play animations on */
const rigged = computed(() => {
  void state.riggedRev;
  return !!app.rigged;
});

const animations = computed(() => [...doc().snapshot.animations]);

/** A name for a new animation of `type`: "BirdWalk" → "walk", made unique. */
function animationName(type: string, rig: string, taken: Set<string>): string {
  const base = (type.startsWith(rig) ? type.slice(rig.length) : type).replace(/^./, (c) => c.toLowerCase()) || 'animation';
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${i}`;
  return name;
}

const offered = computed(() => Object.entries(state.animationTypes).filter(([, info]) => !info.alias && info.rig.toLowerCase() === rigType.value.toLowerCase()));
const addType = ref('');
watch(offered, (o) => {
  if (!o.some(([type]) => type === addType.value)) addType.value = o[0]?.[0] ?? '';
}, { immediate: true });

function addAnimation() {
  const d = docRef.value;
  const type = addType.value;
  const info = state.animationTypes[type];
  if (!info) return;
  const taken = new Set([...d.snapshot.animations.values()].map((a) => a.name ?? ''));
  const attrs: Record<string, string> = { durationSeconds: formatNumber(info.duration), frameCount: formatNumber(info.samples) };
  for (const p of info.parameters) attrs[p.name] = formatNumber(p.default);
  let id = '';
  d.edit(() => (id = d.addAnimation(type, animationName(type, rigType.value, taken), attrs)));
  preview(id);
}

/** Name, timing and parameter sliders of the previewed animation. */
const editor = computed(() => {
  const id = state.previewing;
  const animation = id ? doc().snapshot.animations.get(id) : undefined;
  if (!id || !animation) return undefined;
  const info = state.animationTypes[animation.type];
  const sliders = [
    { label: 'Duration (seconds)', key: 'durationSeconds', min: 0.1, max: 20, step: 0.1, fallback: info?.duration ?? 3 },
    { label: 'Frames', key: 'frameCount', min: 2, max: 600, step: 1, fallback: info?.samples ?? 90 },
    ...(info?.parameters ?? []).map((p) => ({ label: p.label, key: p.name, min: p.min, max: p.max, step: p.step, fallback: p.default })),
  ].map((s) => ({ ...s, value: Number(animation[s.key] ?? s.fallback) }));
  return { id, name: animation.name ?? '', known: !!info, type: animation.type, sliders };
});
/** values shown while a slider is dragged (the document changes when it is let go) */
const dragged = ref<Record<string, number>>({});
watch(() => state.previewing, () => (dragged.value = {}));

function setAnimation(id: string, attrs: Record<string, string>) {
  const d = docRef.value;
  d.edit(() => d.setAnimationAttributes(id, attrs));
}

function formatValue(v: number, step: number) {
  return step >= 1 ? String(Math.round(v)) : v.toFixed(2);
}
/** "Fall Direction (-1 Back, 0 Side, 1 Front)" → "Fall Direction" (the full text is the tooltip). */
function shortLabel(label: string) {
  const at = label.indexOf(' (');
  return at > 0 && label.endsWith(')') ? label.slice(0, at) : label;
}
function removeAnimation(id: string) {
  const d = docRef.value;
  d.edit(() => d.removeAnimation(id));
}
</script>

<template>
  <p v-if="rigType === 'None'" class="rig-hint">
    Animations play on a rig. Choose a rig type in the <a href="#" @click.prevent="state.sideTab = 'Rig'">Rig tab</a> first.
  </p>
  <p v-else-if="!rigged" class="rig-hint">
    Not rigged yet: assign bones to edges in the <a href="#" @click.prevent="state.sideTab = 'Rig'">Rig tab</a>.
  </p>
  <ul class="anim-list">
    <template v-for="[id, animation] in animations" :key="id">
      <li class="anim-row" :class="{ selected: id === state.previewing }" @dblclick="preview(id)">
        <button class="icon" :class="{ on: id === state.previewing }" :title="id === state.previewing ? 'Stop' : 'Play'" @click="preview(id === state.previewing ? undefined : id)">{{ id === state.previewing ? '■' : '▶' }}</button>
        <span class="part-name">{{ animation.name || '(unnamed)' }}</span>
        <span class="part-meta">{{ animation.type }}</span>
        <button class="icon" title="Export the model with only this animation (.glb)" @click="exportGlb(id)">⤓</button>
        <button class="icon" title="Delete animation" @click="removeAnimation(id)">×</button>
      </li>
      <li v-if="editor && editor.id === id" class="anim-editor">
        <label class="anim-param">
          <span>Name</span>
          <input type="text" :value="editor.name" autocomplete="off" spellcheck="false" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" @change="setAnimation(id, { name: ($event.target as HTMLInputElement).value.trim() || editor.name })" />
        </label>
        <label v-for="s in editor.sliders" :key="s.key" class="anim-param" :title="s.label">
          <span>{{ shortLabel(s.label) }}</span>
          <input
            type="range"
            :min="s.min"
            :max="s.max"
            :step="s.step"
            :value="dragged[s.key] ?? s.value"
            @input="dragged[s.key] = Number(($event.target as HTMLInputElement).value)"
            @change="setAnimation(id, { [s.key]: formatNumber(Number(($event.target as HTMLInputElement).value)) }), delete dragged[s.key]"
          />
          <output>{{ formatValue(dragged[s.key] ?? s.value, s.step) }}</output>
        </label>
        <p v-if="!editor.known" class="rig-hint">Unknown animation type {{ editor.type }}</p>
      </li>
    </template>
    <li v-if="!animations.length" class="parts-empty">No animations</li>
  </ul>
  <div v-if="offered.length" class="rig-row">
    <select v-model="addType">
      <option v-for="[type] in offered" :key="type" :value="type">{{ type.startsWith(rigType) ? type.slice(rigType.length) : type }}</option>
    </select>
    <button type="button" @click="addAnimation">Add</button>
  </div>
</template>

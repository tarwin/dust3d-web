<script setup lang="ts">
// The selected part's or group's options (the desktop's component property widget).
// The sections and rows come from editor/part-options-model.ts.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { optionSections, type Row } from '../editor/part-options-model.ts';
import { doc, docRef, optionsTarget, partName, partNumbers, renameGroup, renamePart, setStatus } from '../app/store.ts';
import OptionSlider from './OptionSlider.vue';

const target = computed(() => optionsTarget());
/** The name the title edits, and what shows without one. */
const title = computed(() => {
  const t = target.value;
  if (!t || t.partIds) return undefined;
  if (t.partId) return { value: partName(t.partId), placeholder: `Part ${partNumbers().get(t.partId) ?? ''}` };
  return { value: doc().snapshot.components.get(t.componentId!)?.name ?? '', placeholder: 'Group' };
});
// set from here rather than bound, so a re-render never undoes what is being typed
const titleField = ref<HTMLInputElement>();
watch([() => title.value?.value, titleField], ([value, field]) => {
  if (field && document.activeElement !== field) field.value = value ?? '';
}, { immediate: true });
function rename(e: Event) {
  const t = target.value;
  const name = (e.target as HTMLInputElement).value;
  if (!t) return;
  if (t.partId) renamePart(t.partId, name);
  else renameGroup(t.componentId!, name);
  // shows the name as stored (trimmed), or the placeholder if the same one came back
  (e.target as HTMLInputElement).value = title.value?.value ?? '';
}
function titleKey(e: KeyboardEvent) {
  const input = e.target as HTMLInputElement;
  if (e.key === 'Escape') input.value = title.value?.value ?? '';
  if (e.key === 'Enter' || e.key === 'Escape') input.blur();
}

const sections = computed(() => (target.value ? optionSections(doc(), target.value, setStatus) : []));

/** Sections the user closed, by title. */
const closed = reactive(new Set<string>(JSON.parse(localStorage.getItem('dust3d.closedSections') ?? '[]')));
function toggled(title: string, e: Event) {
  const open = (e.target as HTMLDetailsElement).open;
  if (open === !closed.has(title)) return;
  if (open) closed.delete(title);
  else closed.add(title);
  localStorage.setItem('dust3d.closedSections', JSON.stringify([...closed]));
}

// texture image previews, as object URLs (released when the image changes)
const urls = new Map<Uint8Array, string>();
function imageUrl(data: Uint8Array): string {
  let url = urls.get(data);
  if (!url) {
    url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
    urls.set(data, url);
  }
  return url;
}
watch(sections, (now) => {
  const used = new Set(now.flatMap((s) => s.rows).flatMap((r) => (r.kind === 'image' && r.data ? [r.data] : [])));
  for (const [data, url] of urls) if (!used.has(data)) (URL.revokeObjectURL(url), urls.delete(data));
});
onBeforeUnmount(() => urls.forEach((url) => URL.revokeObjectURL(url)));

function colorInput(row: Extract<Row, { kind: 'color' }>, e: Event) {
  const hex = (e.target as HTMLInputElement).value;
  const d = docRef.value;
  d.beginGesture();
  d.edit(() => row.write(hex));
}

function cutFacePolygon(points: [number, number][]) {
  // y up in the cut face
  return points.map(([x, y]) => `${x},${-y}`).join(' ');
}
</script>

<template>
  <div class="part-options">
    <p v-if="!target || !sections.length" class="rig-hint">Select a part, or click a group, to see its options.</p>
    <template v-else>
      <h3 v-if="target.partIds" class="options-title multi">{{ target.label }}</h3>
      <input
        v-else
        ref="titleField"
        class="options-title"
        type="text"
        :placeholder="title?.placeholder"
        title="Click to rename"
        aria-label="Name"
        autocomplete="off"
        spellcheck="false"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore="true"
        @keydown.stop="titleKey"
        @change="rename"
      />
      <details v-for="section in sections" :key="section.title" class="options-section" :open="!closed.has(section.title)" @toggle="toggled(section.title, $event)">
        <summary>{{ section.title }}</summary>
        <template v-for="row in section.rows" :key="row.key">
          <OptionSlider v-if="row.kind === 'slider'" :row="row" />

          <div v-else-if="row.kind === 'select'" class="rig-row">
            <label>{{ row.label }}</label>
            <select :value="row.value" :title="row.title" @change="row.set(($event.target as HTMLSelectElement).value)">
              <option v-for="[value, label] in row.options" :key="value" :value="value">{{ label }}</option>
            </select>
            <svg v-if="row.cutFace" class="cut-face-preview" viewBox="-1.5 -1.5 3 3" width="28" height="28">
              <!-- the rotation slider spans ±180° -->
              <polygon :points="cutFacePolygon(row.cutFace.points)" :transform="`rotate(${-row.cutFace.rotation * 180})`" />
            </svg>
          </div>

          <label v-else-if="row.kind === 'check'" class="check-row" :title="row.tip">
            <input type="checkbox" :checked="row.checked" @change="row.set(($event.target as HTMLInputElement).checked)" />
            {{ row.label }}
          </label>

          <div v-else-if="row.kind === 'flags'" class="part-flags">
            <button v-for="flag in row.flags" :key="flag.key" type="button" class="flag" :class="{ on: flag.on }" :title="flag.tip" :aria-pressed="flag.on" @click="flag.toggle()">{{ flag.label }}</button>
          </div>

          <p v-else-if="row.kind === 'hint'" class="rig-hint">{{ row.text }}</p>

          <div v-else-if="row.kind === 'color'" class="rig-row" :title="row.tip">
            <label>{{ row.label }}</label>
            <input type="color" class="swatch" :class="{ auto: row.auto?.on }" :value="row.value" :title="row.tip" @input="colorInput(row, $event)" @change="docRef.endGesture()" />
            <button v-if="row.auto" type="button" class="flag" :class="{ on: row.auto.on }" title="Automatic colour" @click="row.auto.set()">Auto</button>
          </div>

          <div v-else-if="row.kind === 'image'" class="rig-row">
            <label>Image</label>
            <div class="image-preview" title="The colour texture for this part (or every part in the group)" :style="row.data ? { backgroundImage: `url(&quot;${imageUrl(row.data)}&quot;)` } : {}">
              {{ row.data ? '' : row.state === 'missing' ? 'missing' : 'none' }}
            </div>
            <button type="button" @click="row.choose()">{{ row.data ? 'Replace…' : 'Choose…' }}</button>
            <button type="button" :disabled="row.state === 'none'" @click="row.clear()">Clear</button>
          </div>

          <div v-else-if="row.kind === 'buttons'" class="button-row">
            <button v-for="b in row.buttons" :key="b.label" type="button" :title="b.title" @click="b.action()">{{ b.label }}</button>
          </div>

          <div v-else-if="row.kind === 'text'" class="rig-row">
            <label>{{ row.label }}</label>
            <input
              type="text"
              :value="row.value"
              :placeholder="row.placeholder"
              :title="row.title"
              autocomplete="off"
              data-1p-ignore
              data-lpignore="true"
        data-bwignore="true"
              @keydown.stop="$event.key === 'Enter' && ($event.target as HTMLInputElement).blur()"
              @change="row.set(($event.target as HTMLInputElement).value)"
            />
          </div>
        </template>
      </details>
    </template>
  </div>
</template>

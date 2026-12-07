<script setup lang="ts">
// A live slider: the document follows it while dragging, as one undo step per drag;
// double-click resets it (removes the attribute).
import { ref, watch } from 'vue';
import type { SliderRow } from '../editor/part-options-model.ts';
import { docRef } from '../app/store.ts';

const props = defineProps<{ row: SliderRow }>();
const value = ref(props.row.value);
let dragging = false;
watch(
  () => props.row.value,
  (v) => {
    if (!dragging) value.value = v;
  },
);

function input(e: Event) {
  dragging = true;
  const v = Number((e.target as HTMLInputElement).value);
  value.value = v;
  const d = docRef.value;
  d.beginGesture();
  d.edit(() => props.row.write(v));
}
function change() {
  dragging = false;
  docRef.value.endGesture();
}
function reset() {
  value.value = props.row.def;
  docRef.value.edit(() => props.row.write(undefined));
}
</script>

<template>
  <label class="anim-param" :class="{ inactive: row.inactive }" :title="`${row.tip ? `${row.tip}\n` : ''}Double-click to reset (${row.def})`">
    <span>{{ row.label }}</span>
    <input type="range" :min="row.min" :max="row.max" :step="row.step" :value="value" @input="input" @change="change" @dblclick="reset" />
    <output>{{ value.toFixed(row.decimals) }}</output>
  </label>
</template>

<script setup lang="ts">
// An inline rename box: focused and selected when it appears; Enter or leaving it
// keeps the name, Escape drops the change.
import { onMounted, ref } from 'vue';

defineProps<{ value: string; placeholder: string }>();
const emit = defineEmits<{ commit: [name: string]; cancel: [] }>();
const input = ref<HTMLInputElement>();
let done = false;

onMounted(() => {
  input.value!.focus();
  input.value!.select();
});

function finish(keep: boolean) {
  if (done) return;
  done = true;
  if (keep) emit('commit', input.value!.value);
  else emit('cancel');
}
</script>

<template>
  <input
    ref="input"
    class="rename"
    type="text"
    :value="value"
    :placeholder="placeholder"
    autocomplete="off"
    spellcheck="false"
    data-1p-ignore
    data-lpignore="true"
    data-bwignore="true"
    @click.stop
    @dblclick.stop
    @keydown.stop="$event.key === 'Enter' ? finish(true) : $event.key === 'Escape' && finish(false)"
    @blur="finish(true)"
  />
</template>

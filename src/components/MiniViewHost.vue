<script setup lang="ts">
// Puts a MiniView's canvas (bone-views.ts) in the page.
import { onMounted, ref } from 'vue';
import type { MiniView } from '../editor/bone-views.ts';

const props = defineProps<{ view: MiniView }>();
const host = ref<HTMLElement>();
onMounted(() => host.value!.append(props.view.element));
</script>

<template>
  <div ref="host" class="mini-view-host" />
</template>

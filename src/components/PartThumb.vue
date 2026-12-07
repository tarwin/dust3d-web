<script setup lang="ts">
// A part's or group's thumbnail: the core's preview mesh (thumbnails.ts), or a cut
// face's outline.
import { onMounted, ref, watch } from 'vue';
import { cutFacePoints } from '../editor/part-options-model.ts';
import { drawCutFace } from '../editor/thumbnails.ts';
import { app, doc, state } from '../app/store.ts';

const props = defineProps<{ componentId?: string; partId?: string; size: number }>();
const canvas = ref<HTMLCanvasElement>();
const empty = ref(true);
const scale = Math.min(devicePixelRatio, 2);

function draw() {
  const c = canvas.value;
  if (!c) return;
  const d = doc();
  const part = props.partId ? d.part(props.partId) : undefined;
  if (part?.target === 'CutFace') {
    drawCutFace(c, cutFacePoints(d, props.partId!));
    empty.value = false;
  } else if (props.componentId) {
    empty.value = !app.thumbnails.draw(props.componentId, c);
  } else {
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    empty.value = true;
  }
}

onMounted(draw);
// new thumbnails, or (for a cut face) its nodes moved
watch(() => [state.thumbRev, props.componentId, props.partId, props.partId && doc().part(props.partId)?.target === 'CutFace' ? state.rev : 0], draw);
</script>

<template>
  <canvas
    ref="canvas"
    class="thumb"
    :class="{ empty }"
    :width="Math.round(size * scale)"
    :height="Math.round(size * scale)"
    :style="{ width: `${size}px`, height: `${size}px` }"
  />
</template>

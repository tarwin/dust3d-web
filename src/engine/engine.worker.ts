/// <reference lib="webworker" />
// Hosts the WASM engine. This worker is the module's main runtime thread; the core's
// own threads are further workers that Emscripten spawns from here. Generation runs
// on a pthread (engine.cc), so this thread stays free to service them.
//
// Requests are coalesced: while one generation runs, newer snapshots replace the
// queued one, so the UI never waits behind stale edits. Texturing runs on its own
// pthread after a mesh, on request; the engine skips it if a newer mesh exists.

import { engineAssets } from '../document/assets.ts';
import type { AnimationClipData, ComponentPreviews, FromEngine, RgbaImage, RigData, TexturedMesh, ToEngine } from './protocol.ts';

// The rig templates the desktop app ships, straight from the submodule.
const rigTemplates = Object.values(
  import.meta.glob('../../vendor/dust3d/application/resources/rig_*.xml', { query: '?raw', import: 'default', eager: true }),
) as string[];

declare const self: DedicatedWorkerGlobalScope;

interface EngineModule {
  HEAPF32: Float32Array;
  HEAPU32: Uint32Array;
  HEAPU8: Uint8Array;
  onGenerated?: (id: number, ptr: number) => void;
  onProbed?: (id: number, ptr: number) => void;
  _d3_probe(id: number, xmlPtr: number): void;
  _d3_result_seams(r: number): number;
  onTextured?: (id: number, ptr: number) => void;
  onAnimated?: (job: number, ptr: number) => void;
  _d3_add_rig_template(xml: number): number;
  _d3_animation_catalog(): number;
  _d3_animate(id: number, job: number, type: number, params: number): void;
  _d3_result_skin_float_count(r: number): number;
  _d3_result_skin_joints(r: number): number;
  _d3_result_skin_weights(r: number): number;
  _d3_result_json(r: number): number;
  _d3_result_matrix_float_count(r: number): number;
  _d3_result_matrices(r: number): number;
  _d3_result_ground_offset(r: number): number;
  _d3_result_rig_error(r: number): number;
  _malloc(size: number): number;
  _d3_texture(id: number, maxAtlasSize: number): void;
  _d3_add_image(idPtr: number, rgba: number, width: number, height: number): void;
  _d3_add_decoded_image(encoded: number, encodedSize: number, rgba: number, width: number, height: number): void;
  _d3_add_model(idPtr: number, glb: number, size: number): void;
  _d3_clear_assets(): void;
  _d3_result_uv_float_count(r: number): number;
  _d3_result_uvs(r: number): number;
  _d3_result_material_flags(r: number): number;
  _d3_result_image_width(r: number, which: number): number;
  _d3_result_image_height(r: number, which: number): number;
  _d3_result_image_rgba(r: number, which: number): number;
  stringToNewUTF8(s: string): number;
  UTF8ToString(ptr: number): string;
  _free(ptr: number): void;
  _d3_generate(id: number, xmlPtr: number, rootDirty: number): void;
  _d3_reset_cache(): void;
  _d3_set_smooth_shading_angle(degrees: number): void;
  _d3_result_ok(r: number): number;
  _d3_result_ms(r: number): number;
  _d3_result_corner_count(r: number): number;
  _d3_result_positions(r: number): number;
  _d3_result_normals(r: number): number;
  _d3_result_colors(r: number): number;
  _d3_result_edge_float_count(r: number): number;
  _d3_result_edges(r: number): number;
  _d3_result_log(r: number): number;
  _d3_result_preview_json(r: number): number;
  _d3_result_preview_float_count(r: number): number;
  _d3_result_preview_floats(r: number): number;
  _d3_result_preview_index_count(r: number): number;
  _d3_result_preview_indices(r: number): number;
  _d3_result_free(r: number): void;
}

const post = (message: FromEngine, transfer: Transferable[] = []) => self.postMessage(message, transfer);

let engine: EngineModule | undefined;
let running = false;
let queued: Extract<ToEngine, { type: 'generate' }> | undefined;
const probes: Extract<ToEngine, { type: 'probe' }>[] = [];
let resetPending = false;
// Generation waits while a document's assets are decoded (its imported models are
// part of the mesh).
let assetsLoading: Promise<void> | undefined;

// Copies a float range out of the (shared, growable) heap into a plain buffer that
// can be transferred to the page. Read HEAPF32 each time: it is replaced on growth.
function copyFloats(ptr: number, count: number): Float32Array {
  const start = ptr >>> 2;
  return engine!.HEAPF32.slice(start, start + count);
}

function pump() {
  if (!engine || running || assetsLoading) return;
  // Probes wait for the live generation (both write the core's seam report)
  if (!queued) {
    const probe = probes.shift();
    if (!probe) return;
    running = true;
    const xml = engine.stringToNewUTF8(probe.xml);
    engine._d3_probe(probe.id, xml);
    engine._free(xml);
    return;
  }
  const request = queued;
  queued = undefined;
  running = true;
  if (resetPending) {
    engine._d3_reset_cache();
    resetPending = false;
  }
  const xml = engine.stringToNewUTF8(request.xml);
  engine._d3_generate(request.id, xml, request.rootDirty ? 1 : 0); // copies the string before returning
  engine._free(xml);
}

function meshOf(r: number) {
  const e = engine!;
  const corners = e._d3_result_corner_count(r);
  return {
    positions: copyFloats(e._d3_result_positions(r), corners * 3),
    normals: copyFloats(e._d3_result_normals(r), corners * 3),
    colors: copyFloats(e._d3_result_colors(r), corners * 4),
    edges: copyFloats(e._d3_result_edges(r), e._d3_result_edge_float_count(r)),
  };
}

function imageOf(r: number, which: number): RgbaImage | undefined {
  const e = engine!;
  const width = e._d3_result_image_width(r, which);
  const height = e._d3_result_image_height(r, which);
  if (!width || !height) return undefined;
  const at = e._d3_result_image_rgba(r, which);
  return { width, height, data: new Uint8ClampedArray(e.HEAPU8.slice(at, at + width * height * 4).buffer) };
}

function rigOf(r: number): RigData | undefined {
  const e = engine!;
  const json = e.UTF8ToString(e._d3_result_json(r));
  if (!json) return undefined;
  const skin = e._d3_result_skin_float_count(r);
  return {
    bones: JSON.parse(json),
    skinJoints: copyFloats(e._d3_result_skin_joints(r), skin),
    skinWeights: copyFloats(e._d3_result_skin_weights(r), skin),
    boneMatrices: copyFloats(e._d3_result_matrices(r), e._d3_result_matrix_float_count(r)),
    groundOffset: e._d3_result_ground_offset(r),
  };
}

function onAnimated(job: number, r: number) {
  const e = engine!;
  try {
    const status = e._d3_result_ok(r) as 0 | 1 | 3;
    const json = e.UTF8ToString(e._d3_result_json(r));
    const clip: AnimationClipData | undefined =
      status === 1 && json ? { ...JSON.parse(json), data: copyFloats(e._d3_result_matrices(r), e._d3_result_matrix_float_count(r)) } : undefined;
    post({ type: 'animation', job, status, ms: e._d3_result_ms(r), log: e.UTF8ToString(e._d3_result_log(r)), clip }, clip ? [clip.data.buffer] : []);
  } finally {
    e._d3_result_free(r);
  }
}

function onTextured(id: number, r: number) {
  const e = engine!;
  try {
    const status = e._d3_result_ok(r) as 0 | 1 | 3;
    let mesh: TexturedMesh | undefined;
    const transfer: Transferable[] = [];
    const color = status === 1 ? imageOf(r, 0) : undefined;
    if (color) {
      const flags = e._d3_result_material_flags(r);
      mesh = {
        ...meshOf(r),
        uvs: copyFloats(e._d3_result_uvs(r), e._d3_result_uv_float_count(r)),
        color,
        normal: imageOf(r, 1),
        orm: imageOf(r, 2),
        hasMetalness: !!(flags & 1),
        hasRoughness: !!(flags & 2),
        hasOcclusion: !!(flags & 4),
        alpha: !!(flags & 8),
        rig: rigOf(r),
        rigError: e.UTF8ToString(e._d3_result_rig_error(r)) || undefined,
      };
      transfer.push(mesh.positions.buffer, mesh.normals.buffer, mesh.colors.buffer, mesh.edges.buffer, mesh.uvs.buffer);
      if (mesh.rig) transfer.push(mesh.rig.skinJoints.buffer, mesh.rig.skinWeights.buffer, mesh.rig.boneMatrices.buffer);
      for (const image of [mesh.color, mesh.normal, mesh.orm]) if (image) transfer.push(image.data.buffer);
    }
    post({ type: 'texture', id, status: mesh ? 1 : status === 1 ? 0 : status, ms: e._d3_result_ms(r), log: e.UTF8ToString(e._d3_result_log(r)), mesh }, transfer);
  } finally {
    e._d3_result_free(r);
  }
}

async function decode(bytes: Uint8Array): Promise<{ width: number; height: number; rgba: Uint8ClampedArray } | undefined> {
  try {
    const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    return { width: canvas.width, height: canvas.height, rgba: context.getImageData(0, 0, canvas.width, canvas.height).data };
  } catch {
    return undefined;
  }
}

async function loadAssets(assets: { name: string; data: Uint8Array }[]) {
  const e = engine!;
  const { models, images, embedded } = engineAssets(assets);
  const [decodedEmbedded, decodedImages] = await Promise.all([
    Promise.all(embedded.map(decode)),
    Promise.all(images.map((image) => decode(image.encoded))),
  ]);
  const copy = (bytes: Uint8Array | Uint8ClampedArray) => {
    const ptr = e._malloc(bytes.length);
    e.HEAPU8.set(bytes, ptr);
    return ptr;
  };
  const free = (...ptrs: number[]) => ptrs.forEach((ptr) => e._free(ptr));
  e._d3_clear_assets();
  for (const { id, glb } of models) {
    const [idPtr, data] = [e.stringToNewUTF8(id), copy(glb)];
    e._d3_add_model(idPtr, data, glb.length);
    free(idPtr, data);
  }
  embedded.forEach((encoded, i) => {
    const image = decodedEmbedded[i];
    if (!image) return;
    const [enc, rgba] = [copy(encoded), copy(image.rgba)];
    e._d3_add_decoded_image(enc, encoded.length, rgba, image.width, image.height);
    free(enc, rgba);
  });
  images.forEach(({ id }, i) => {
    const image = decodedImages[i];
    if (!image) return;
    const [idPtr, rgba] = [e.stringToNewUTF8(id), copy(image.rgba)];
    e._d3_add_image(idPtr, rgba, image.width, image.height);
    free(idPtr, rgba);
  });
}

function previewsOf(r: number): ComponentPreviews {
  const e = engine!;
  const start = e._d3_result_preview_indices(r) >>> 2;
  return {
    components: JSON.parse(e.UTF8ToString(e._d3_result_preview_json(r)) || '[]'),
    floats: copyFloats(e._d3_result_preview_floats(r), e._d3_result_preview_float_count(r)),
    indices: e.HEAPU32.slice(start, start + e._d3_result_preview_index_count(r)),
  };
}

function onProbed(id: number, r: number) {
  const e = engine!;
  try {
    const positions = copyFloats(e._d3_result_positions(r), e._d3_result_corner_count(r) * 3);
    post(
      {
        type: 'probe',
        id,
        status: e._d3_result_ok(r) as 0 | 1 | 2,
        ms: e._d3_result_ms(r),
        log: e.UTF8ToString(e._d3_result_log(r)),
        positions,
        seams: e.UTF8ToString(e._d3_result_seams(r)),
      },
      [positions.buffer],
    );
  } finally {
    e._d3_result_free(r);
    running = false;
    pump();
  }
}

function onGenerated(id: number, r: number) {
  const e = engine!;
  try {
    const mesh = meshOf(r);
    const previews = previewsOf(r);
    post(
      {
        type: 'result',
        id,
        status: e._d3_result_ok(r) as 0 | 1 | 2,
        ms: e._d3_result_ms(r),
        log: e.UTF8ToString(e._d3_result_log(r)),
        mesh,
        previews,
      },
      [mesh.positions.buffer, mesh.normals.buffer, mesh.colors.buffer, mesh.edges.buffer, previews.floats.buffer, previews.indices.buffer],
    );
  } finally {
    e._d3_result_free(r);
    running = false;
    pump();
  }
}

self.onmessage = (event: MessageEvent<ToEngine>) => {
  const message = event.data;
  switch (message.type) {
    case 'generate':
      // A reset must not be lost when its request is superseded by a newer one.
      if (message.resetCache) resetPending = true;
      queued = message;
      pump();
      break;
    case 'probe':
      probes.push(message);
      pump();
      break;
    case 'setSmoothShadingAngle':
      engine?._d3_set_smooth_shading_angle(message.degrees);
      break;
    case 'setAssets': {
      // Sent before the new document's first generation; that waits for this.
      const previous = assetsLoading ?? Promise.resolve();
      const loading = previous.then(() => engineReady).then(() => loadAssets(message.assets));
      assetsLoading = loading;
      loading
        .catch((error) => console.error('dust3d: loading assets failed', error))
        .finally(() => {
          if (assetsLoading === loading) assetsLoading = undefined;
          pump();
        });
      break;
    }
    case 'texture':
      engine?._d3_texture(message.id, message.maxAtlasSize);
      break;
    case 'animate': {
      if (!engine) break;
      const lines = Object.entries(message.params).map(([k, v]) => `${k}=${v}`).join('\n');
      const [type, params] = [engine.stringToNewUTF8(message.animationType), engine.stringToNewUTF8(lines)];
      engine._d3_animate(message.id, message.job, type, params); // copied before returning
      engine._free(type);
      engine._free(params);
      break;
    }
  }
};

let markReady!: () => void;
const engineReady = new Promise<void>((resolve) => (markReady = resolve));

async function start() {
  if (!self.crossOriginIsolated) {
    throw new Error('The page is not cross-origin isolated (COOP/COEP headers missing), so WebAssembly threads are unavailable.');
  }
  // Served as-is from public/engine (Emscripten output; not bundled by Vite).
  const url = new URL(`${import.meta.env.BASE_URL}engine/dust3d-engine.mjs`, self.location.origin).href;
  const { default: createEngine } = await import(/* @vite-ignore */ url);
  engine = (await createEngine()) as EngineModule;
  engine.onGenerated = onGenerated;
  engine.onProbed = onProbed;
  engine.onTextured = onTextured;
  engine.onAnimated = onAnimated;
  for (const xml of rigTemplates) {
    const ptr = engine.stringToNewUTF8(xml);
    engine._d3_add_rig_template(ptr);
    engine._free(ptr);
  }
  const animationTypes = JSON.parse(engine.UTF8ToString(engine._d3_animation_catalog())).types;
  markReady();
  post({ type: 'ready', threads: navigator.hardwareConcurrency, animationTypes });
  pump();
}

start().catch((error) => post({ type: 'error', message: String(error?.message ?? error) }));

/// <reference lib="webworker" />
// Hosts the WASM engine. This worker is the module's main runtime thread; the core's
// own threads are further workers that Emscripten spawns from here. Generation runs
// on a pthread (engine.cc), so this thread stays free to service them.
//
// Requests are coalesced: while one generation runs, newer snapshots replace the
// queued one, so the UI never waits behind stale edits.

import type { FromEngine, ToEngine } from './protocol.ts';

declare const self: DedicatedWorkerGlobalScope;

interface EngineModule {
  HEAPF32: Float32Array;
  onGenerated?: (id: number, ptr: number) => void;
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
  _d3_result_free(r: number): void;
}

const post = (message: FromEngine, transfer: Transferable[] = []) => self.postMessage(message, transfer);

let engine: EngineModule | undefined;
let running = false;
let queued: Extract<ToEngine, { type: 'generate' }> | undefined;
let resetPending = false;

// Copies a float range out of the (shared, growable) heap into a plain buffer that
// can be transferred to the page. Read HEAPF32 each time: it is replaced on growth.
function copyFloats(ptr: number, count: number): Float32Array {
  const start = ptr >>> 2;
  return engine!.HEAPF32.slice(start, start + count);
}

function pump() {
  if (!engine || running || !queued) return;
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

function onGenerated(id: number, r: number) {
  const e = engine!;
  try {
    const corners = e._d3_result_corner_count(r);
    const mesh = {
      positions: copyFloats(e._d3_result_positions(r), corners * 3),
      normals: copyFloats(e._d3_result_normals(r), corners * 3),
      colors: copyFloats(e._d3_result_colors(r), corners * 4),
      edges: copyFloats(e._d3_result_edges(r), e._d3_result_edge_float_count(r)),
    };
    post(
      {
        type: 'result',
        id,
        status: e._d3_result_ok(r) as 0 | 1 | 2,
        ms: e._d3_result_ms(r),
        log: e.UTF8ToString(e._d3_result_log(r)),
        mesh,
      },
      [mesh.positions.buffer, mesh.normals.buffer, mesh.colors.buffer, mesh.edges.buffer],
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
    case 'setSmoothShadingAngle':
      engine?._d3_set_smooth_shading_angle(message.degrees);
      break;
  }
};

async function start() {
  if (!self.crossOriginIsolated) {
    throw new Error('The page is not cross-origin isolated (COOP/COEP headers missing), so WebAssembly threads are unavailable.');
  }
  // Served as-is from public/engine (Emscripten output; not bundled by Vite).
  const url = new URL(`${import.meta.env.BASE_URL}engine/dust3d-engine.mjs`, self.location.origin).href;
  const { default: createEngine } = await import(/* @vite-ignore */ url);
  engine = (await createEngine()) as EngineModule;
  engine.onGenerated = onGenerated;
  post({ type: 'ready', threads: navigator.hardwareConcurrency });
  pump();
}

start().catch((error) => post({ type: 'error', message: String(error?.message ?? error) }));

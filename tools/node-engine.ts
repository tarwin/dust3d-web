// The Node build of the engine with a promise API, for tools and tests.
import { join } from 'node:path';
import { engineAssets } from '../src/document/assets.ts';
import { decodePng } from './png.ts';
import { readdirSync, readFileSync } from 'node:fs';

/** The rig templates the desktop app ships (application/resources/rig_*.xml). */
export function rigTemplates(): string[] {
  const dir = new URL('../vendor/dust3d/application/resources/', import.meta.url).pathname;
  return readdirSync(dir).filter((f) => /^rig_.*\.xml$/.test(f)).map((f) => readFileSync(join(dir, f), 'utf8'));
}

export interface NodeResult {
  status: number;
  ms: number;
  triangles: number;
  positions: Float32Array;
  log: string;
}

export interface NodeImage {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface NodeTexture {
  /** 1 ok, 3 stale, 0 failed */
  status: number;
  ms: number;
  triangles: number;
  uvs: Float32Array;
  color: NodeImage;
  normal: NodeImage;
  orm: NodeImage;
  emissive: NodeImage;
  materialFlags: number;
  log: string;
  /** rigged models: bones, per-corner joints/weights (4 each), matrices per bone (rest world, inverse bind) */
  bones: { name: string; parent: string }[];
  skinJoints: Float32Array;
  skinWeights: Float32Array;
  boneMatrices: Float32Array;
  groundOffset: number;
  rigError: string;
}

export interface NodeAnimation {
  /** 1 ok, 3 stale, 0 failed */
  status: number;
  ms: number;
  log: string;
  header: { duration: number; loop: boolean; frames: number; rootMotion: string; events: unknown[] } | null;
  /** per frame: time, then 16 floats per bone */
  frames: Float32Array;
}

export interface NodeProbe {
  status: number;
  ms: number;
  positions: Float32Array;
  log: string;
  /** the core's SEAM_REPORT lines */
  seams: string;
}

export interface NodeEngine {
  generate(xml: string, rootDirty: boolean): Promise<NodeResult>;
  /** A full rebuild in a cache of its own, with the seam report (the live cache is untouched). */
  probe(xml: string): Promise<NodeProbe>;
  /** Textures the generation with this id (the latest one; see generate's return). */
  texture(maxAtlasSize: number): Promise<NodeTexture>;
  /** Registers a document's images and imported models (decoding the PNGs). */
  loadAssets(assets: { name: string; data: Uint8Array }[]): void;
  /** Animation `type` on the rig of the latest texture() (params: the animation's attributes). */
  animate(type: string, params: Record<string, string>): Promise<NodeAnimation>;
  resetCache(): void;
  /** Every animation type: its rig, timing and parameters (the engine's catalog). */
  animationTypes: Record<string, { rig: string; alias: boolean }>;
  close(): void;
}

export async function loadNodeEngine(): Promise<NodeEngine> {
  const root = new URL('..', import.meta.url).pathname;
  const { default: create } = await import(join(root, 'build/engine/node/dust3d-engine-node.mjs'));
  const engine = await create();
  const pending = new Map<number, (r: NodeResult) => void>();
  engine.onGenerated = (id: number, ptr: number) => {
    const corners = engine._d3_result_corner_count(ptr);
    const at = engine._d3_result_positions(ptr) >>> 2;
    const r: NodeResult = {
      status: engine._d3_result_ok(ptr),
      ms: engine._d3_result_ms(ptr),
      triangles: corners / 3,
      positions: engine.HEAPF32.slice(at, at + corners * 3),
      log: engine.UTF8ToString(engine._d3_result_log(ptr)),
    };
    engine._d3_result_free(ptr);
    pending.get(id)!(r);
    pending.delete(id);
  };
  const pendingProbes = new Map<number, (r: NodeProbe) => void>();
  engine.onProbed = (id: number, ptr: number) => {
    const corners = engine._d3_result_corner_count(ptr);
    const at = engine._d3_result_positions(ptr) >>> 2;
    const r: NodeProbe = {
      status: engine._d3_result_ok(ptr),
      ms: engine._d3_result_ms(ptr),
      positions: engine.HEAPF32.slice(at, at + corners * 3),
      log: engine.UTF8ToString(engine._d3_result_log(ptr)),
      seams: engine.UTF8ToString(engine._d3_result_seams(ptr)),
    };
    engine._d3_result_free(ptr);
    pendingProbes.get(id)!(r);
    pendingProbes.delete(id);
  };
  let nextProbe = 1;
  const pendingTextures = new Map<number, (r: NodeTexture) => void>();
  const image = (ptr: number, which: number): NodeImage => {
    const width = engine._d3_result_image_width(ptr, which);
    const height = engine._d3_result_image_height(ptr, which);
    const at = engine._d3_result_image_rgba(ptr, which);
    return { width, height, rgba: width ? engine.HEAPU8.slice(at, at + width * height * 4) : new Uint8Array(0) };
  };
  engine.onTextured = (id: number, ptr: number) => {
    const uvCount = engine._d3_result_uv_float_count(ptr);
    const uvAt = engine._d3_result_uvs(ptr) >>> 2;
    const r: NodeTexture = {
      status: engine._d3_result_ok(ptr),
      ms: engine._d3_result_ms(ptr),
      triangles: engine._d3_result_corner_count(ptr) / 3,
      uvs: engine.HEAPF32.slice(uvAt, uvAt + uvCount),
      color: image(ptr, 0),
      normal: image(ptr, 1),
      orm: image(ptr, 2),
      emissive: image(ptr, 3),
      materialFlags: engine._d3_result_material_flags(ptr),
      log: engine.UTF8ToString(engine._d3_result_log(ptr)),
      ...rigOf(ptr),
    };
    engine._d3_result_free(ptr);
    pendingTextures.get(id)!(r);
    pendingTextures.delete(id);
  };
  const floats = (ptr: number, count: number) => engine.HEAPF32.slice(ptr >>> 2, (ptr >>> 2) + count);
  function rigOf(ptr: number) {
    const json = engine.UTF8ToString(engine._d3_result_json(ptr));
    const skinCount = engine._d3_result_skin_float_count(ptr);
    return {
      bones: json ? JSON.parse(json) : [],
      skinJoints: floats(engine._d3_result_skin_joints(ptr), skinCount),
      skinWeights: floats(engine._d3_result_skin_weights(ptr), skinCount),
      boneMatrices: floats(engine._d3_result_matrices(ptr), engine._d3_result_matrix_float_count(ptr)),
      groundOffset: engine._d3_result_ground_offset(ptr),
      rigError: engine.UTF8ToString(engine._d3_result_rig_error(ptr)),
    };
  }
  const pendingAnimations = new Map<number, (r: NodeAnimation) => void>();
  engine.onAnimated = (job: number, ptr: number) => {
    const json = engine.UTF8ToString(engine._d3_result_json(ptr));
    const r: NodeAnimation = {
      status: engine._d3_result_ok(ptr),
      ms: engine._d3_result_ms(ptr),
      log: engine.UTF8ToString(engine._d3_result_log(ptr)),
      header: json ? JSON.parse(json) : null,
      frames: floats(engine._d3_result_matrices(ptr), engine._d3_result_matrix_float_count(ptr)),
    };
    engine._d3_result_free(ptr);
    pendingAnimations.get(job)!(r);
    pendingAnimations.delete(job);
  };
  for (const xml of rigTemplates()) {
    const ptr = engine.stringToNewUTF8(xml);
    engine._d3_add_rig_template(ptr);
    engine._free(ptr);
  }
  let nextJob = 1;
  // Emscripten unrefs its pthread workers under Node; keep the loop alive meanwhile.
  const keepAlive = setInterval(() => {}, 1000);
  let nextId = 1;
  return {
    generate(xml, rootDirty) {
      const id = nextId++;
      const p = new Promise<NodeResult>((resolve) => pending.set(id, resolve));
      const ptr = engine.stringToNewUTF8(xml);
      engine._d3_generate(id, ptr, rootDirty ? 1 : 0);
      engine._free(ptr);
      return p;
    },
    probe(xml) {
      const id = nextProbe++;
      const p = new Promise<NodeProbe>((resolve) => pendingProbes.set(id, resolve));
      const ptr = engine.stringToNewUTF8(xml);
      engine._d3_probe(id, ptr);
      engine._free(ptr);
      return p;
    },
    texture(maxAtlasSize) {
      const id = nextId - 1;
      const p = new Promise<NodeTexture>((resolve) => pendingTextures.set(id, resolve));
      engine._d3_texture(id, maxAtlasSize);
      return p;
    },
    loadAssets(assets) {
      const copy = (bytes: Uint8Array) => {
        const ptr = engine._malloc(bytes.length);
        engine.HEAPU8.set(bytes, ptr);
        return ptr;
      };
      engine._d3_clear_assets();
      const { models, images, embedded } = engineAssets(assets);
      for (const { id, glb } of models) {
        const [idPtr, data] = [engine.stringToNewUTF8(id), copy(glb)];
        engine._d3_add_model(idPtr, data, glb.length);
        engine._free(data);
        engine._free(idPtr);
      }
      for (const encoded of embedded) {
        const image = decodePng(encoded);
        const [enc, rgba] = [copy(encoded), copy(image.rgba)];
        engine._d3_add_decoded_image(enc, encoded.length, rgba, image.width, image.height);
        engine._free(enc);
        engine._free(rgba);
      }
      for (const { id, encoded } of images) {
        const image = decodePng(encoded);
        const [idPtr, rgba] = [engine.stringToNewUTF8(id), copy(image.rgba)];
        engine._d3_add_image(idPtr, rgba, image.width, image.height);
        engine._free(rgba);
        engine._free(idPtr);
      }
    },
    animate(type, params) {
      const job = nextJob++;
      const p = new Promise<NodeAnimation>((resolve) => pendingAnimations.set(job, resolve));
      const lines = Object.entries(params).map(([k, v]) => `${k}=${v}`).join('\n');
      const [typePtr, paramsPtr] = [engine.stringToNewUTF8(type), engine.stringToNewUTF8(lines)];
      engine._d3_animate(nextId - 1, job, typePtr, paramsPtr);
      engine._free(typePtr);
      engine._free(paramsPtr);
      return p;
    },
    resetCache: () => engine._d3_reset_cache(),
    animationTypes: JSON.parse(engine.UTF8ToString(engine._d3_animation_catalog())).types,
    close: () => clearInterval(keepAlive),
  };
}

/** Order-independent fingerprint of a mesh: its triangles, sorted, rounded to 1e-5. */
export function meshFingerprint(positions: Float32Array): string {
  const triangles: string[] = [];
  const q = (v: number) => Math.round(v * 1e5);
  for (let i = 0; i < positions.length; i += 9) {
    const corners = [0, 3, 6].map((o) => `${q(positions[i + o])},${q(positions[i + o + 1])},${q(positions[i + o + 2])}`);
    // the same triangle may start at any corner
    const k = corners.indexOf([...corners].sort()[0]);
    triangles.push([corners[k], corners[(k + 1) % 3], corners[(k + 2) % 3]].join(' '));
  }
  triangles.sort();
  let hash = 0;
  for (const t of triangles) for (let i = 0; i < t.length; i++) hash = (Math.imul(hash, 31) + t.charCodeAt(i)) | 0;
  return `${triangles.length}:${(hash >>> 0).toString(16)}`;
}

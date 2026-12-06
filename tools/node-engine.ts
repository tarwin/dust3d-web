// The Node build of the engine with a promise API, for tools and tests.
import { join } from 'node:path';

export interface NodeResult {
  status: number;
  ms: number;
  triangles: number;
  positions: Float32Array;
  log: string;
}

export interface NodeEngine {
  generate(xml: string, rootDirty: boolean): Promise<NodeResult>;
  resetCache(): void;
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
    resetCache: () => engine._d3_reset_cache(),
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

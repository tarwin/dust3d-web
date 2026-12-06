// Headless check of the WASM engine against the Dust3D test models.
//   node tools/test-models.ts [model-dir] [--only name]
// Needs the Node build: build/engine/node/dust3d-engine-node.mjs (npm run build:engine).

import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { readDs3 } from '../src/ds3.ts';

const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const modelDir = args.find((a) => !a.startsWith('--') && a !== only) ?? join(root, 'public/models');

const { default: createEngine } = await import(join(root, 'build/engine/node/dust3d-engine-node.mjs'));
const engine = await createEngine();

const pending = new Map<number, (r: any) => void>();
engine.onGenerated = (id: number, ptr: number) => {
  const r = {
    ok: engine._d3_result_ok(ptr),
    ms: engine._d3_result_ms(ptr),
    triangles: engine._d3_result_corner_count(ptr) / 3,
    edges: engine._d3_result_edge_float_count(ptr) / 6,
    log: engine.UTF8ToString(engine._d3_result_log(ptr)),
  };
  engine._d3_result_free(ptr);
  pending.get(id)!(r);
  pending.delete(id);
};
let nextId = 1;
function generate(xml: string): Promise<any> {
  const id = nextId++;
  const p = new Promise((resolve) => pending.set(id, resolve));
  const ptr = engine.stringToNewUTF8(xml);
  engine._d3_generate(id, ptr, 1);
  engine._free(ptr);
  return p;
}

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.name.endsWith('.ds3')) yield path;
  }
}

// Emscripten unrefs its pthread workers under Node; keep the loop alive while we wait.
const keepAlive = setInterval(() => {}, 1000);
const rows = [];
let failures = 0;
for await (const path of walk(modelDir)) {
  const name = relative(modelDir, path);
  if (only && !name.includes(only)) continue;
  const ds3 = readDs3(new Uint8Array(await readFile(path)));
  engine._d3_reset_cache();
  const cold = await generate(ds3.modelXml);
  const warm = await generate(ds3.modelXml); // nothing marked __dirty: served from the cache
  const status = cold.ok === 1 ? 'ok' : cold.ok === 2 ? 'partial' : 'FAIL';
  if (cold.ok === 0 || cold.triangles === 0) failures++;
  rows.push({
    model: name,
    status,
    triangles: cold.triangles,
    'cold ms': Math.round(cold.ms),
    'warm ms': Math.round(warm.ms),
    'warm tris': warm.triangles === cold.triangles ? '=' : warm.triangles,
    ...(cold.log ? { log: cold.log } : {}),
  });
  console.error(`${status.padEnd(7)} ${name}  ${cold.triangles} tris  ${Math.round(cold.ms)} ms / warm ${Math.round(warm.ms)} ms`);
}
clearInterval(keepAlive);
console.table(rows);
process.exit(failures ? 1 : 0);

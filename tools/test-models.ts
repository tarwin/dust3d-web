// Headless check of the WASM engine against the Dust3D test models (with their
// imported models and images).
//   node tools/test-models.ts [model-dir] [--only name]
// Needs the Node build: build/engine/node/dust3d-engine-node.mjs (npm run build:engine).

import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { readDs3 } from '../src/ds3.ts';
import { loadNodeEngine } from './node-engine.ts';

const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const modelDir = args.find((a) => !a.startsWith('--') && a !== only) ?? join(root, 'public/models');

const engine = await loadNodeEngine();

async function* walk(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else if (entry.name.endsWith('.ds3')) yield path;
  }
}

const rows = [];
let failures = 0;
for await (const path of walk(modelDir)) {
  const name = relative(modelDir, path);
  if (only && !name.includes(only)) continue;
  const ds3 = readDs3(new Uint8Array(await readFile(path)));
  engine.loadAssets(ds3.items.filter((i) => i.name !== 'model.xml').map((i) => ({ name: i.name, data: ds3.get(i.name)! })));
  engine.resetCache();
  const cold = await engine.generate(ds3.modelXml, true);
  const warm = await engine.generate(ds3.modelXml, true); // nothing marked __dirty: served from the cache
  const status = cold.status === 1 ? 'ok' : cold.status === 2 ? 'partial' : 'FAIL';
  // Every test model generates whole (all parts), now imported models are supported.
  if (cold.status !== 1 || cold.triangles === 0) failures++;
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
engine.close();
console.table(rows);
process.exit(failures ? 1 : 0);

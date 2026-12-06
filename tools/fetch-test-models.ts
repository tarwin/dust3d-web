// Downloads the Dust3D test models (github.com/huxingyi/dust3d-test-models) into
// public/models and writes public/models/index.json for the model picker.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const out = join(root, 'public/models');
const tree = await (await fetch('https://api.github.com/repos/huxingyi/dust3d-test-models/git/trees/main?recursive=1')).json();
const paths: string[] = tree.tree.map((e: { path: string }) => e.path).filter((p: string) => p.endsWith('.ds3')).sort();
for (const path of paths) {
  const res = await fetch(`https://raw.githubusercontent.com/huxingyi/dust3d-test-models/main/${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  await mkdir(dirname(join(out, path)), { recursive: true });
  await writeFile(join(out, path), new Uint8Array(await res.arrayBuffer()));
  console.log(path);
}
await writeFile(join(out, 'index.json'), JSON.stringify(paths, null, 2) + '\n');

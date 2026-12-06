// Every test model textures: UVs in range, an atlas of the requested size, charts
// covering a fair share of it. --png DIR writes the colour atlases for a look.
//   node tools/test-textures.ts [--only name] [--size 1024] [--png DIR]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDs3 } from '../src/ds3.ts';
import { loadNodeEngine } from './node-engine.ts';
import { encodePng } from './png.ts';

const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const only = arg('--only');
const size = Number(arg('--size') ?? 1024);
const pngDir = arg('--png');
const paths: string[] = JSON.parse(await readFile(join(root, 'public/models/index.json'), 'utf8'));
const engine = await loadNodeEngine();
if (pngDir) await mkdir(pngDir, { recursive: true });

let failures = 0;
for (const path of paths) {
  if (only && !path.includes(only)) continue;
  const ds3 = readDs3(new Uint8Array(await readFile(join(root, 'public/models', path))));
  engine.loadAssets(ds3.items.filter((i) => i.name !== 'model.xml').map((i) => ({ name: i.name, data: ds3.get(i.name)! })));
  engine.resetCache();
  const mesh = await engine.generate(ds3.modelXml, true);
  const t = await engine.texture(size);
  const problems: string[] = [];
  if (t.status !== 1) problems.push(`status ${t.status} ${t.log}`);
  if (t.uvs.length !== t.triangles * 6) problems.push(`uvs ${t.uvs.length} for ${t.triangles} triangles`);
  if ([...t.uvs].some((v) => !(v >= -0.02 && v <= 1.02))) problems.push('uv far outside [0,1]');
  if (t.color.width !== size || t.color.height !== size) problems.push(`atlas ${t.color.width}x${t.color.height}`);
  // texels painted (alpha > 0) after dilation
  let painted = 0;
  for (let i = 3; i < t.color.rgba.length; i += 4) if (t.color.rgba[i] > 0) painted++;
  const coverage = painted / (t.color.width * t.color.height || 1);
  if (coverage < 0.2) problems.push(`only ${(coverage * 100).toFixed(0)}% painted`);
  if (problems.length) failures++;
  console.log(
    `${problems.length ? 'FAIL' : 'ok  '} ${path.padEnd(26)} ${String(t.triangles).padStart(5)} tris (mesh ${mesh.triangles})  ${t.ms.toFixed(0).padStart(5)}ms  ` +
      `painted ${(coverage * 100).toFixed(0)}%  normal ${t.normal.width ? 'yes' : 'no'}  orm ${t.orm.width ? 'yes' : 'no'}${problems.length ? '  ' + problems.join('; ') : ''}`,
  );
  if (pngDir) await writeFile(join(pngDir, path.replace(/[/]/g, '_').replace(/\.ds3$/, '.png')), encodePng(t.color.width, t.color.height, t.color.rgba));
}
engine.close();
process.exit(failures ? 1 : 0);

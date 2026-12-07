// Every rigged test model rigs (on its UV-mapped mesh, as the desktop does) and plays
// every animation it carries.
//   node tools/test-rig.ts [--only name]
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EditorDocument } from '../src/document/document.ts';
import { serializeSnapshotXml } from '../src/document/snapshot.ts';
import { loadNodeEngine } from './node-engine.ts';

const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const paths: string[] = JSON.parse(await readFile(join(root, 'public/models/index.json'), 'utf8'));
const engine = await loadNodeEngine();

let failures = 0;
for (const path of paths) {
  if (only && !path.includes(only)) continue;
  const doc = EditorDocument.fromDs3(new Uint8Array(await readFile(join(root, 'public/models', path))), path);
  const rigType = doc.snapshot.canvas.rigType ?? 'None';
  if (rigType === 'None') continue;
  engine.loadAssets(doc.assets);
  engine.resetCache();
  await engine.generate(serializeSnapshotXml(doc.snapshot), true);
  const t = await engine.texture(256);
  const problems: string[] = [];
  const corners = t.triangles * 3;
  if (!t.bones.length) problems.push(`not rigged: ${t.rigError || t.log}`);
  if (t.skinJoints.length !== corners * 4 || t.skinWeights.length !== corners * 4) problems.push('skin size');
  if (t.boneMatrices.length !== t.bones.length * 32) problems.push('bone matrices');
  for (let c = 0; c < corners && problems.length < 3; c++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      sum += t.skinWeights[c * 4 + k];
      if (!(t.skinJoints[c * 4 + k] >= 0 && t.skinJoints[c * 4 + k] < t.bones.length)) problems.push(`joint out of range at ${c}`);
    }
    if (Math.abs(sum - 1) > 1e-3) problems.push(`weights sum ${sum} at ${c}`);
  }
  // rest world × inverse bind is the identity for every bone
  for (let b = 0; b < t.bones.length; b++) {
    const w = t.boneMatrices.subarray(b * 32, b * 32 + 16), inv = t.boneMatrices.subarray(b * 32 + 16, b * 32 + 32);
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        let v = 0;
        for (let k = 0; k < 4; k++) v += w[k * 4 + i] * inv[j * 4 + k];
        if (Math.abs(v - (i === j ? 1 : 0)) > 1e-3) problems.push(`bind of ${t.bones[b].name}`), (i = j = 4);
      }
  }
  const played: string[] = [];
  for (const [, animation] of doc.snapshot.animations) {
    const { id: _id, name, type, ...params } = animation;
    const a = await engine.animate(type, params);
    const stride = 1 + t.bones.length * 16;
    if (a.status !== 1 || !a.header) problems.push(`${name}: ${a.log || 'status ' + a.status}`);
    else if (a.frames.length !== a.header.frames * stride || a.header.frames < 2) problems.push(`${name}: ${a.header.frames} frames`);
    else if (a.frames.some((v) => !Number.isFinite(v))) problems.push(`${name}: non-finite`);
    else played.push(`${name} ${a.header.frames}f ${a.ms.toFixed(0)}ms`);
  }
  if (problems.length) failures++;
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${path.padEnd(26)} ${rigType.padEnd(10)} ${String(t.bones.length).padStart(3)} bones  ground ${t.groundOffset.toFixed(3)}  ${played.join(', ') || 'no animations'}${problems.length ? '\n     ' + problems.slice(0, 6).join('; ') : ''}`);
}
engine.close();
process.exit(failures ? 1 : 0);

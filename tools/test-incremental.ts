// Incremental generation must match a cold one. For each test model, applies a run of
// edits through EditorDocument; after each, generates with the engine's cache and the
// diff-based __dirty flags (what the editor does), then from scratch, and compares.
//   node tools/test-incremental.ts [--only name]

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DirtyTracker } from '../src/document/dirty.ts';
import { EditorDocument } from '../src/document/document.ts';
import { serializeSnapshotXml } from '../src/document/snapshot.ts';
import { loadNodeEngine, meshFingerprint } from './node-engine.ts';

const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const paths: string[] = JSON.parse(await readFile(join(root, 'public/models/index.json'), 'utf8'));
const engine = await loadNodeEngine();

// Deterministic picks, so failures reproduce.
let seed = 1;
const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];

function largestPart(doc: EditorDocument): string {
  const counts = new Map<string, number>();
  for (const n of doc.nodes()) counts.set(n.partId, (counts.get(n.partId) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}
const nodesOf = (doc: EditorDocument, partId: string) => doc.nodes().filter((n) => n.partId === partId);

const edits: [string, (doc: EditorDocument) => void][] = [
  ['radius', (doc) => doc.edit(() => doc.addRadius(nodesOf(doc, largestPart(doc)).slice(0, 3).map((n) => n.id), 0.01))],
  ['move', (doc) => doc.edit(() => doc.moveNodes(nodesOf(doc, pick([...doc.snapshot.parts.keys()])).map((n) => n.id), { x: 0.02, y: -0.01, z: 0.015 }))],
  ['split', (doc) => {
    // a node with two or more edges, so removing it splits its part
    const middle = nodesOf(doc, largestPart(doc)).filter((n) => doc.edgesOf(n.id).length >= 2);
    if (middle.length) doc.edit(() => doc.remove({ nodes: [pick(middle).id] }));
  }],
  ['extend', (doc) => {
    const ends = doc.nodes().filter((n) => doc.edgesOf(n.id).length === 1);
    const from = pick(ends.length ? ends : doc.nodes());
    doc.edit(() => doc.addNode({ x: from.x + 0.05, y: from.y + 0.03, z: from.z - 0.04, radius: from.radius * 0.8 }, from.id));
  }],
  ['new part', (doc) => {
    // (checked below: a new part must add triangles, not only match a cold build)
    // well clear of the model, so a union cannot swallow it
    const o = doc.origin!;
    const right = Math.max(...doc.nodes().map((n) => n.x + n.radius)) + 0.3;
    doc.edit(() => {
      const a = doc.addNode({ x: right, y: o.y - 0.2, z: o.z, radius: 0.03 })!;
      doc.addNode({ x: right + 0.05, y: o.y - 0.3, z: o.z + 0.05, radius: 0.02 }, a);
    });
  }],
  ['join parts', (doc) => {
    const parts = [...doc.snapshot.parts.keys()];
    if (parts.length < 2) return;
    const a = pick(nodesOf(doc, parts[0]));
    const b = pick(nodesOf(doc, parts[parts.length - 1]));
    if (a && b) doc.edit(() => doc.addEdge(a.id, b.id));
  }],
  ['mirror', (doc) => {
    const partId = pick([...doc.snapshot.parts.keys()]);
    doc.edit(() => doc.setPartAttributes([partId], { xMirrored: doc.part(partId)!.xMirrored === 'true' ? 'false' : 'true' }));
  }],
  ['group', (doc) => {
    const top = doc.childrenOf('');
    if (top.length >= 2) doc.edit(() => doc.groupComponents(top.slice(0, 2)));
  }],
  ['subtract', (doc) => {
    // the newest group (or a part) cuts into the rest
    const target = [...doc.snapshot.components.keys()].filter((id) => doc.isGroup(id)).pop() ?? doc.childrenOf('')[0];
    if (target) doc.edit(() => doc.setComponentAttributes([target], { combineMode: 'Inversion' }));
  }],
  ['reorder', (doc) => {
    const top = doc.childrenOf('');
    if (top.length >= 2) doc.edit(() => doc.moveComponentBy(top[top.length - 1], -1));
  }],
  ['cut face', (doc) => {
    const partId = largestPart(doc);
    doc.edit(() => doc.setPartAttributes([partId], { cutFace: pick(['Triangle', 'Pentagon', 'Hexagon']), cutRotation: '0.25' }));
  }],
  ['deform', (doc) => {
    const partId = pick([...doc.snapshot.parts.keys()]);
    doc.edit(() => doc.setPartAttributes([partId], { deformThickness: '1.4', deformWidth: '0.6' }));
  }],
  ['hard, no rings', (doc) => {
    const partId = pick([...doc.snapshot.parts.keys()]);
    doc.edit(() => doc.setPartAttributes([partId], { hard: 'true', interpolated: 'false', metallic: '0.7', roughness: '0.3' }));
  }],
  ['smooth cutoff', (doc) => {
    const id = pick(doc.childrenOf(''));
    if (id) doc.edit(() => doc.setComponentAttributes([id], { smoothCutoffDegrees: '45' }));
  }],
  ['skin wrap', (doc) => {
    const group = [...doc.snapshot.components.keys()].find((id) => doc.isGroup(id));
    if (group) doc.edit(() => doc.setComponentAttributes([group], { wrap: 'Skin', wrapFaces: '600' }));
  }],
  ['unwrap', (doc) => {
    const group = [...doc.snapshot.components.keys()].find((id) => doc.isGroup(id));
    if (group) doc.edit(() => doc.setComponentAttributes([group], { wrap: undefined, wrapFaces: undefined }));
  }],
  ['ungroup', (doc) => {
    const group = [...doc.snapshot.components.keys()].find((id) => doc.isGroup(id));
    if (group) doc.edit(() => doc.ungroupComponent(group));
  }],
  ['delete part', (doc) => {
    const parts = [...doc.snapshot.parts.keys()];
    const partId = parts[parts.length - 1];
    doc.edit(() => doc.remove({ nodes: nodesOf(doc, partId).map((n) => n.id) }));
  }],
  ['undo x3', (doc) => { doc.undo(); doc.undo(); doc.undo(); }],
  ['redo', (doc) => doc.redo()],
];

let failures = 0;
for (const path of paths) {
  if (only && !path.includes(only)) continue;
  const doc = EditorDocument.fromDs3(new Uint8Array(await readFile(join(root, 'public/models', path))), path);
  const tracker = new DirtyTracker();
  engine.loadAssets(doc.assets);
  engine.resetCache();
  const first = tracker.engineInput(doc.snapshot);
  await engine.generate(first.xml, first.rootDirty);
  seed = 1;
  const report: string[] = [];
  let ok = true;
  let previousTriangles = 0;
  for (const [name, apply] of edits) {
    apply(doc);
    const input = tracker.engineInput(doc.snapshot);
    const warm = await engine.generate(input.xml, input.rootDirty);
    // Cold: a second engine state would be cleaner; resetting and regenerating, then
    // re-priming the cache with the same snapshot, keeps one engine.
    engine.resetCache();
    const cold = await engine.generate(serializeSnapshotXml(doc.snapshot), true);
    let same = meshFingerprint(warm.positions) === meshFingerprint(cold.positions);
    if (name === 'new part' && warm.triangles <= previousTriangles) same = false;
    previousTriangles = warm.triangles;
    ok &&= same;
    report.push(`${name} ${same ? 'ok' : `MISMATCH warm ${warm.triangles} / cold ${cold.triangles}`} (${warm.ms.toFixed(0)}/${cold.ms.toFixed(0)}ms)`);
    // The engine's cache now holds the cold generation of this same snapshot, which
    // is what the tracker believes it holds.
  }
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${path}: ${report.join(', ')}`);
}
engine.close();
process.exit(failures ? 1 : 0);

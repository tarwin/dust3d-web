// The agent toolkit (src/agent) against the Node build of the engine:
//   1. every test model decompiles to a spec that compiles back to the same mesh;
//   2. every example spec (mcp/examples) parses, lints and generates, and its seams score;
//   3. the seam tuner lowers the penalty of a model with bad seams.
//   node tools/test-agent.ts [--only name] [--verbose]
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { EditorDocument } from '../src/document/document.ts';
import { serializeSnapshotXml } from '../src/document/snapshot.ts';
import { meshMetrics } from '../src/agent/metrics.ts';
import { scoreSeams } from '../src/agent/seams.ts';
import { compileSpec } from '../src/agent/spec/compile.ts';
import { decompileSnapshot } from '../src/agent/spec/decompile.ts';
import { lintSpec } from '../src/agent/spec/lint.ts';
import { type JsonObject, parseSpec, specGroups } from '../src/agent/spec/model.ts';
import { applyVariant } from '../src/agent/spec/variant.ts';
import { tuneSeams } from '../src/agent/tune.ts';
import { rigTemplateMap } from '../src/rig-template-parse.ts';
import { loadNodeEngine, meshFingerprint, rigTemplates } from './node-engine.ts';

const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : undefined;
const verbose = args.includes('--verbose');
const engine = await loadNodeEngine();
const rigs = new Map([...rigTemplateMap(rigTemplates())].map(([type, t]) => [type, t.bones.map((b) => b.name)]));
const lintContext = { rigs, animationTypes: engine.animationTypes };
let failures = 0;
const fail = (line: string) => {
  failures++;
  console.log(`FAIL ${line}`);
};

// 1. Round trip of the test models.
const paths: string[] = JSON.parse(await readFile(join(root, 'public/models/index.json'), 'utf8'));
for (const path of paths) {
  if (only && !path.includes(only)) continue;
  const doc = EditorDocument.fromDs3(new Uint8Array(await readFile(join(root, 'public/models', path))), path);
  engine.loadAssets(doc.assets);
  engine.resetCache();
  const original = await engine.generate(serializeSnapshotXml(doc.snapshot), true);
  const { spec, warnings } = decompileSnapshot(doc.snapshot, path.split('/').pop()!.replace('.ds3', ''));
  const assetIds = new Set(doc.assets.map((a) => /\{[^}]+\}/.exec(a.name)?.[0] ?? '').filter(Boolean));
  let compiled;
  try {
    const model = parseSpec(spec);
    compiled = compileSpec(model, { origin: doc.origin, assetIds });
  } catch (error) {
    fail(`${path}: ${(error as Error).message}`);
    continue;
  }
  engine.resetCache();
  const again = await engine.generate(serializeSnapshotXml(compiled.snapshot), true);
  const [a, b] = [meshFingerprint(original.positions), meshFingerprint(again.positions)];
  if (a !== b) fail(`${path}: round trip changed the mesh (${original.triangles} -> ${again.triangles} triangles)${warnings.length ? `; ${warnings.join('; ')}` : ''}`);
  else console.log(`ok   round trip ${path.padEnd(26)} ${String(original.triangles).padStart(5)} tris${warnings.length ? `  (${warnings.length} notes)` : ''}`);
  if (verbose && warnings.length) console.log(`     ${warnings.join('\n     ')}`);
}

// 2. The example specs.
const examplesDir = join(root, 'mcp/examples');
const examples = (await readdir(examplesDir)).filter((f) => f.endsWith('.json')).sort();
const loaded = new Map<string, JsonObject>();
for (const file of examples) {
  if (only && !file.includes(only)) continue;
  const data = JSON.parse(await readFile(join(examplesDir, file), 'utf8')) as JsonObject;
  loaded.set(file, data);
  try {
    const model = parseSpec(data);
    const lint = lintSpec(model, lintContext).filter((l) => !l.startsWith('info:') && !l.startsWith('advisory:'));
    const { snapshot } = compileSpec(model);
    const probe = await engine.probe(serializeSnapshotXml(snapshot, { includeInternal: true }));
    const shells = specGroups(model.elements).filter((g) => g.stitch).map((g) => g.name);
    const seams = scoreSeams(probe.seams, shells);
    const metrics = meshMetrics(probe.positions);
    const problems = [...lint];
    if (probe.status !== 1) problems.push(`generation status ${probe.status}: ${probe.log}`);
    if (!seams.seams.length && !probe.seams.includes('SEAM_REPORT')) problems.push('no seam report');
    if (problems.length) fail(`${file}: ${problems.join('; ')}`);
    else console.log(`ok   example ${file.padEnd(18)} ${String(metrics.triangles).padStart(5)} tris  ${metrics.islands} islands  ${seams.seams.length} seams, penalty ${seams.totalPenalty} (${seams.bad.length} bad)  ${probe.ms.toFixed(0)} ms`);
    if (verbose) for (const s of seams.bad) console.log(`     ${s.part}: ${s.problems.join('; ')}`);
    // decompiling the compiled example and compiling again gives the same mesh
    const back = decompileSnapshot(snapshot, model.name);
    const again = compileSpec(parseSpec(back.spec), { origin: { x: Number(snapshot.canvas.originX), y: Number(snapshot.canvas.originY), z: Number(snapshot.canvas.originZ) } });
    const probe2 = await engine.probe(serializeSnapshotXml(again.snapshot, { includeInternal: true }));
    if (meshFingerprint(probe2.positions) !== meshFingerprint(probe.positions)) fail(`${file}: spec -> document -> spec round trip changed the mesh`);
    // mirrored shells read back as one group with mirror: true, not as X and X~mirror
    const mirrorCopies = JSON.stringify(back.spec).match(/"name":"[^"]*~mirror"/g);
    if (mirrorCopies) fail(`${file}: decompile kept mirror copies ${mirrorCopies.join(', ')}`);
  } catch (error) {
    fail(`${file}: ${(error as Error).stack}`);
  }
}

// 3. Variants and the tuner.
const fox = loaded.get('fox.json');
if (fox) {
  const variant = applyVariant(fox, { name: 'arctic_fox', recolor: { '#cc6a2c': '#f4f4f4' }, remove: ['tail_tip'], scale: 1.2 });
  const model = parseSpec(variant);
  if (model.elements.some((e) => e.name === 'tail_tip')) fail('variant: remove kept tail_tip');
  const body = model.elements.find((e) => e.name === 'body');
  if (body?.kind !== 'part' || Math.abs(body.nodes[0][3] - 0.144) > 1e-6) fail('variant: scale');
  else console.log('ok   variant (recolor, remove, scale)');

  const evaluate = async (spec: JsonObject) => {
    const m = parseSpec(spec);
    const { snapshot } = compileSpec(m);
    const probe = await engine.probe(serializeSnapshotXml(snapshot, { includeInternal: true }));
    return probe.status === 0 ? undefined : scoreSeams(probe.seams, specGroups(m.elements).filter((g) => g.stitch).map((g) => g.name));
  };
  // thin legs on a thick body (slivers, resolution mismatch) and ears that float (left alone)
  const blob: JsonObject = {
    name: 'blob',
    parts: [
      { name: 'body', nodes: [[0, 0.5, -0.3, 0.3], [0, 0.55, 0.3, 0.28]], color: '#888888' },
      { name: 'leg', mirror: true, nodes: [[0.2, 0.35, 0.1, 0.05], [0.25, 0.0, 0.1, 0.05]] },
      { name: 'neck', nodes: [[0, 0.7, 0.4, 0.06], [0, 0.95, 0.55, 0.12]] },
      { name: 'ear', mirror: true, nodes: [[0.08, 1.02, 0.55, 0.02], [0.12, 1.2, 0.5, 0.01]] },
    ],
  };
  const started = performance.now();
  const result = await tuneSeams(blob, evaluate, { log: verbose ? (l) => console.log(`     ${l}`) : undefined });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (result.penaltyAfter > result.penaltyBefore - 10) fail(`tune: penalty ${result.penaltyBefore} -> ${result.penaltyAfter}`);
  else console.log(`ok   tune: penalty ${result.penaltyBefore} -> ${result.penaltyAfter}, ${result.changes.length} changes, ${result.evaluations} evaluations, ${seconds} s`);

  // A mirrored stitched fin, tuned the way the MCP tool does it (from the document read
  // back): the fin stays one mirrored group, its tips stay put and its roots move only a
  // little along their lines.
  const fin: JsonObject = {
    name: 'fin_fish',
    parts: [
      { name: 'body', flatten: { x: 0.55 }, cutFace: 'Hexagon', nodes: [[0, 0, 0.34, 0.05], [0, 0.01, 0.26, 0.14], [0, 0.03, 0.1, 0.2], [0, 0.03, -0.06, 0.16], [0, 0.03, -0.2, 0.08]] },
      {
        name: 'pectoral_fin', stitch: 'lines', mirror: true, color: '#d9502f',
        lines: [
          { nodes: [[0.08, -0.04, 0.16, 0.025], [0.17, -0.1, 0.06, 0.003]] },
          { nodes: [[0.08, -0.06, 0.12, 0.025], [0.16, -0.13, 0.03, 0.003]] },
        ],
      },
    ],
  };
  const finDoc = compileSpec(parseSpec(fin)).snapshot;
  const readBack = decompileSnapshot(finDoc, 'fin_fish').spec;
  const finTuned = await tuneSeams(readBack, evaluate, { target: 0 });
  const shellsAfter = (finTuned.spec.parts as JsonObject[]).filter((e) => e.stitch === 'lines');
  const problems: string[] = [];
  if (shellsAfter.length !== 1 || shellsAfter[0].name !== 'pectoral_fin' || shellsAfter[0].mirror !== true) problems.push(`shells after tuning: ${shellsAfter.map((g) => `${g.name}${g.mirror ? ' (mirror)' : ''}`).join(', ')}`);
  else {
    const before = (fin.parts as JsonObject[])[1].lines as JsonObject[];
    (shellsAfter[0].lines as JsonObject[]).forEach((line, i) => {
      const [a, b] = [line.nodes as number[][], before[i].nodes as number[][]];
      if (a[1].some((v, k) => Math.abs(v - b[1][k]) > 1e-6)) problems.push(`line ${i} tip moved`);
      const moved = Math.hypot(a[0][0] - b[0][0], a[0][1] - b[0][1], a[0][2] - b[0][2]);
      const segment = Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]);
      if (moved > 0.5 * segment + 1e-6) problems.push(`line ${i} root moved ${moved.toFixed(3)} (segment ${segment.toFixed(3)})`);
    });
  }
  if (problems.length) fail(`tune mirrored fin: ${problems.join('; ')}`);
  else console.log(`ok   tune mirrored fin: penalty ${finTuned.penaltyBefore} -> ${finTuned.penaltyAfter}, ${finTuned.changes.map((c) => `${c.part}: ${c.change}`).join('; ') || 'no changes'}`);
}

engine.close();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);

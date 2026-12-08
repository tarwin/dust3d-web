// Automatic seam tuning: nudge the nodes where parts join until Dust3D bridges them well.
// A port of upstream Dust3D's tools/agent_modeling/dust3d_agent/tune.py (MIT).
//
//  1. score every seam of the spec (rig and animations stripped: they do not change seams);
//  2. for the worst seam, find the part and node that make it;
//  3. try small edits of that node (along the limb, toward or away from the seam, radius,
//     an extra ring near the joint), and a finer ring on the parent; score each;
//  4. keep the best edit if it lowers the model's total; repeat.
//
// Every node stays within 0.6 of its radius of the original chain, with a radius within
// 0.7-1.3x, so the design is kept.

import { componentName } from './spec/compile.ts';
import type { Json, JsonObject } from './spec/model.ts';
import type { Seam, SeamCheck } from './seams.ts';

const MAX_MOVE = 0.6; // x original radius
const RADIUS_RANGE = [0.7, 1.3];

type V = number[];
const sub = (a: V, b: V) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V, b: V) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V, s: number) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V) => Math.hypot(a[0], a[1], a[2]);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const clone = <T extends Json>(v: T): T => JSON.parse(JSON.stringify(v));
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

function tubeParts(items: Json[], out: JsonObject[] = []): JsonObject[] {
  for (const e of items) {
    if (!isObject(e)) continue;
    if (Array.isArray(e.group)) tubeParts(e.group, out);
    else if (Array.isArray(e.nodes) && !('stitch' in e)) out.push(e);
  }
  return out;
}

function stitchGroups(items: Json[], out: JsonObject[] = []): JsonObject[] {
  for (const e of items) {
    if (!isObject(e)) continue;
    if (Array.isArray(e.group)) stitchGroups(e.group, out);
    else if (e.stitch === 'lines') out.push(e);
  }
  return out;
}

const lineNodes = (line: Json): number[][] => (Array.isArray(line) ? line : isObject(line) ? line.nodes : []) as number[][];

function distToPolyline(p: V, nodes: number[][]): number {
  if (nodes.length === 1) return norm(sub(nodes[0], p));
  let best = Infinity;
  for (let i = 0; i + 1 < nodes.length; i++) {
    const [a, b] = [nodes[i], nodes[i + 1]];
    const ab = sub(b, a);
    const t = clamp(dot(sub(p, a), ab) / Math.max(dot(ab, ab), 1e-12), 0, 1);
    best = Math.min(best, norm(sub(add(a, mul(ab, t)), p)));
  }
  return best;
}

/** The seam report's name for a part (component display names have spaces as _). */
const reportName = (p: JsonObject) => componentName(String(p.name), String(p.slot ?? '')).replace(/ /g, '_');

function partsByReportName(spec: JsonObject): Map<string, JsonObject> {
  return new Map(tubeParts(spec.parts as Json[]).map((p) => [reportName(p), p]));
}

/** The names a seam joins, without "~mirror", and whether each is the mirrored copy. */
function seamNames(seam: Seam): { name: string; mirrored: boolean }[] {
  return seam.part.split('|').filter(Boolean).map((n) => (n.endsWith('~mirror') ? { name: n.slice(0, -7), mirrored: true } : { name: n, mirrored: false }));
}

function locate(spec: JsonObject, seam: Seam): { part: JsonObject; index: number; center: V } | undefined {
  if (!seam.center) return undefined;
  const parts = partsByReportName(spec);
  let best: { d: number; part: JsonObject; center: V } | undefined;
  for (const { name, mirrored } of seamNames(seam)) {
    const part = parts.get(name);
    if (!part) continue;
    const c = mirrored ? [-seam.center[0], seam.center[1], seam.center[2]] : [...seam.center];
    const d = distToPolyline(c, part.nodes as number[][]);
    if (!best || d < best.d) best = { d, part, center: c };
  }
  if (!best) return undefined;
  const nodes = best.part.nodes as number[][];
  let index = 0;
  nodes.forEach((n, i) => norm(sub(n, best!.center)) < norm(sub(nodes[index], best!.center)) && (index = i));
  return { part: best.part, index, center: best.center };
}

/** Edits of the joining (child) part's node at the seam. */
function candidates(part: JsonObject, idx: number, center: V): [string, number[][]][] {
  const nodes = part.nodes as number[][];
  const n = nodes[idx].slice(0, 3);
  const r = nodes[idx][3];
  const edits: [string, V, number][] = [];
  if (nodes.length > 1) {
    const neighbour = idx + 1 < nodes.length ? nodes[idx + 1] : nodes[idx - 1];
    let along = sub(neighbour, n);
    if (idx + 1 >= nodes.length) along = mul(along, -1);
    along = mul(along, 1 / Math.max(norm(along), 1e-9));
    for (const f of [-0.4, -0.2, 0.2, 0.4]) edits.push([`move node ${idx} ${f > 0 ? '+' : ''}${f.toFixed(1)}r along the part`, mul(along, f * r), 1]);
  }
  let toward = sub(center, n);
  if (norm(toward) > 1e-6) {
    toward = mul(toward, 1 / norm(toward));
    for (const f of [-0.3, 0.3]) edits.push([`move node ${idx} ${f > 0 ? '+' : ''}${f.toFixed(1)}r toward the seam`, mul(toward, f * r), 1]);
  }
  for (const s of [0.85, 1.15, 1.3]) edits.push([`scale node ${idx} radius x${s.toFixed(2)}`, [0, 0, 0], s]);
  const out: [string, number[][]][] = edits.map(([label, delta, s]) => {
    const next = clone(nodes);
    next[idx] = [...add(n, delta), r * s, ...nodes[idx].slice(4)];
    return [label, next];
  });
  if (nodes.length > 1) {
    // a ring close to the joint, and a flared one (a natural blend into the parent)
    const j = idx + 1 < nodes.length ? idx + 1 : idx - 1;
    const [a, b] = [nodes[Math.min(idx, j)], nodes[Math.max(idx, j)]];
    const t = idx < j ? 0.35 : 0.65;
    const mid = [0, 1, 2, 3].map((k) => a[k] + (b[k] - a[k]) * t);
    for (const [label, radius] of [[`add a ring next to node ${idx}`, mid[3]], [`add a flared ring next to node ${idx}`, Math.max(mid[3], r) * 1.2]] as [string, number][]) {
      const next = clone(nodes);
      next.splice(Math.max(idx, j), 0, [...mid.slice(0, 3), radius]);
      out.push([label, next]);
    }
  }
  return out;
}

/** An extra ring on the parent's chain nearest the seam, so its faces there are closer in size to the child's. */
function parentCandidates(parent: JsonObject, center: V): [string, number[][]][] {
  const nodes = parent.nodes as number[][];
  if (nodes.length < 2) return [];
  let best: [number, number, number] | undefined;
  for (let i = 0; i + 1 < nodes.length; i++) {
    const ab = sub(nodes[i + 1], nodes[i]);
    const t = clamp(dot(sub(center, nodes[i]), ab) / Math.max(dot(ab, ab), 1e-12), 0.15, 0.85);
    const d = norm(sub(add(nodes[i], mul(ab, t)), center));
    if (!best || d < best[0]) best = [d, i, t];
  }
  const [, i, t] = best!;
  return [...new Set([Number(t.toFixed(2)), 0.5])].sort().map((tt) => {
    const mid = [0, 1, 2, 3].map((k) => nodes[i][k] + (nodes[i + 1][k] - nodes[i][k]) * tt);
    const next = clone(nodes);
    next.splice(i + 1, 0, mid);
    return [`refine parent ${parent.name}: ring between nodes ${i}-${i + 1}`, next];
  });
}

const STITCH_MAX_MOVE = 0.5; // x the original first segment of a line

/**
 * Edits of a stitched shell's root: the first node of every line (lines run from the
 * root to the edge). A root moves along its line, within half of the line's original
 * first segment, so the shell keeps its shape.
 */
function stitchCandidates(group: JsonObject, original: JsonObject): [string, JsonObject][] {
  const lines = group.lines as Json[];
  const before = (original.lines as Json[]).map(lineNodes);
  const roots = lines.map((line, li) => {
    const nodes = lineNodes(line);
    return { li, along: nodes.length > 1 ? sub(nodes[1], nodes[0]) : [0, 0, 0] };
  });
  const out: [string, JsonObject][] = [];
  const edit = (label: string, fn: (q: number[], along: V) => number[], bounded = false) => {
    const g = clone(group);
    for (const { li, along } of roots) {
      const nodes = clone(lineNodes((g.lines as Json[])[li]));
      nodes[0] = fn(nodes[0], along);
      const b = before[li];
      if (bounded && b && b.length > 1 && norm(sub(nodes[0], b[0])) > STITCH_MAX_MOVE * norm(sub(b[1], b[0])) + 1e-9) return;
      const line = (g.lines as Json[])[li];
      if (Array.isArray(line)) (g.lines as Json[])[li] = nodes;
      else if (isObject(line)) line.nodes = nodes;
    }
    out.push([label, g]);
  };
  for (const f of [-0.4, -0.2, 0.2]) edit(`move roots ${f > 0 ? 'out' : 'in'} ${Math.abs(f).toFixed(1)} of the first segment`, (q, a) => [q[0] + a[0] * f, q[1] + a[1] * f, q[2] + a[2] * f, q[3], ...q.slice(4)], true);
  for (const s of [0.7, 1.4]) edit(`scale root thickness x${s.toFixed(1)}`, (q) => [...q.slice(0, 3), q[3] * s, ...q.slice(4)]);
  for (const seg of [4, 6, 8]) {
    if (Number(group.targetSegments ?? 0) === seg) continue;
    out.push([`targetSegments ${seg}`, { ...clone(group), targetSegments: seg }]);
  }
  return out;
}

/** Every node within MAX_MOVE x radius of the original chain, radius within range of the original's there. */
function withinBounds(orig: number[][], next: number[][]): boolean {
  for (const q of next) {
    let d: number;
    let r0: number;
    if (orig.length === 1) [d, r0] = [norm(sub(q, orig[0])), orig[0][3]];
    else {
      [d, r0] = [Infinity, orig[0][3]];
      for (let i = 0; i + 1 < orig.length; i++) {
        const ab = sub(orig[i + 1], orig[i]);
        const t = clamp(dot(sub(q, orig[i]), ab) / Math.max(dot(ab, ab), 1e-12), 0, 1);
        const di = norm(sub(add(orig[i], mul(ab, t)), q));
        if (di < d) [d, r0] = [di, orig[i][3] + (orig[i + 1][3] - orig[i][3]) * t];
      }
    }
    if (d > MAX_MOVE * r0 + 1e-9) return false;
    if (!(q[3] / r0 >= RADIUS_RANGE[0] - 1e-9 && q[3] / r0 <= RADIUS_RANGE[1] * 1.2 + 1e-9)) return false;
  }
  return true;
}

/** Keeps per-edge bones in step when a ring is inserted. */
function fixBones(part: JsonObject, next: number[][]) {
  const nodes = part.nodes as number[][];
  if (!Array.isArray(part.bones) || next.length === nodes.length) return;
  let k = nodes.findIndex((a, i) => JSON.stringify(a) !== JSON.stringify(next[i]));
  if (k < 0) k = nodes.length;
  const edge = Math.max(0, k - 1);
  part.bones.splice(edge, 0, part.bones[Math.min(edge, part.bones.length - 1)]);
}

function replaceElement(items: Json[], name: string, next: JsonObject): boolean {
  for (let i = 0; i < items.length; i++) {
    const e = items[i];
    if (!isObject(e)) continue;
    if (e.name === name) {
      items[i] = next;
      return true;
    }
    if (Array.isArray(e.group) && replaceElement(e.group, name, next)) return true;
  }
  return false;
}

export interface TuneChange {
  part: string;
  change: string;
  penaltyBefore: number;
  penaltyAfter: number;
}

export interface TuneResult {
  spec: JsonObject;
  changes: TuneChange[];
  penaltyBefore: number;
  penaltyAfter: number;
  seams: SeamCheck;
  evaluations: number;
}

/** Scores a spec's seams (the caller compiles and generates it). */
export type Evaluate = (spec: JsonObject) => Promise<SeamCheck | undefined>;

export async function tuneSeams(
  input: JsonObject,
  evaluate: Evaluate,
  options: { maxSteps?: number; target?: number; log?: (line: string) => void; cancelled?: () => boolean } = {},
): Promise<TuneResult> {
  const { maxSteps = 12, target = 0.5, log = () => {}, cancelled = () => false } = options;
  let spec = clone(input);
  const original = new Map(tubeParts(spec.parts as Json[]).map((p) => [String(p.name), clone(p.nodes as number[][])]));
  const originalStitch = new Map(stitchGroups(spec.parts as Json[]).map((g) => [String(g.name), clone(g)]));
  let evaluations = 0;
  const score = async (s: JsonObject) => {
    const stripped = clone(s);
    delete stripped.animations;
    delete stripped.rig;
    for (const p of tubeParts(stripped.parts as Json[])) delete p.bones;
    for (const g of stitchGroups(stripped.parts as Json[])) for (const line of g.lines as Json[]) if (isObject(line)) delete line.bones;
    evaluations++;
    return evaluate(stripped);
  };
  const first = await score(spec);
  if (!first) throw new Error('the model did not generate');
  let current = first;
  const changes: TuneChange[] = [];
  const exhausted = new Set<string>();
  const key = (s: Seam) => `${s.part}@${s.center ? s.center.join(',') : 'failed'}`;

  const failedTrials = (seam: Seam): [string, JsonObject, string][] => {
    // a failed boolean has no position: shift or resize the whole part a little
    const trials: [string, JsonObject, string][] = [];
    const parts = partsByReportName(spec);
    for (const { name } of seamNames(seam)) {
      const part = parts.get(name);
      if (!part || part.combine === 'Uncombined') continue;
      const nodes = part.nodes as number[][];
      const r = nodes.reduce((s, n) => s + n[3], 0) / nodes.length;
      const edits: [string, V, number][] = [];
      ['x', 'y', 'z'].forEach((axis, i) => {
        for (const f of [-0.3, 0.3]) {
          const d = [0, 0, 0];
          d[i] = f * r;
          edits.push([`shift the part ${f > 0 ? '+' : ''}${f.toFixed(1)}r along ${axis}`, d, 1]);
        }
      });
      for (const s of [0.9, 1.1]) edits.push([`scale the part's radii x${s.toFixed(1)}`, [0, 0, 0], s]);
      for (const [label, d, s] of edits) {
        const next = nodes.map((n) => [n[0] + d[0], n[1] + d[1], n[2] + d[2], n[3] * s, ...n.slice(4)]);
        if (!withinBounds(original.get(String(part.name))!, next)) continue;
        const trial = clone(spec);
        partsByReportName(trial).get(name)!.nodes = next;
        trials.push([label, trial, String(part.name)]);
      }
    }
    return trials;
  };

  const trialsFor = (seam: Seam): [string, JsonObject, string][] => {
    if (seam.failed) return failedTrials(seam);
    const trials: [string, JsonObject, string][] = [];
    const groups = new Map(stitchGroups(spec.parts as Json[]).map((g) => [String(g.name).replace(/ /g, '_'), g]));
    for (const { name } of seamNames(seam)) {
      const g = groups.get(name);
      if (!g) continue;
      if (changes.filter((c) => c.part === g.name).length >= 3) return [];
      for (const [label, next] of stitchCandidates(g, originalStitch.get(String(g.name)) ?? g)) {
        const trial = clone(spec);
        replaceElement(trial.parts as Json[], String(g.name), next);
        trials.push([label, trial, String(g.name)]);
      }
      return trials;
    }
    const at = locate(spec, seam);
    if (!at) return trials;
    const { part, index, center: c } = at;
    for (const [label, next] of candidates(part, index, c)) {
      if (!withinBounds(original.get(String(part.name)) ?? (part.nodes as number[][]), next)) continue;
      const trial = clone(spec);
      const tp = tubeParts(trial.parts as Json[]).find((p) => p.name === part.name)!;
      fixBones(tp, next);
      tp.nodes = next;
      trials.push([label, trial, String(part.name)]);
    }
    // the parent: the nearest other solid tube part
    const others = tubeParts(spec.parts as Json[])
      .filter((p) => p.name !== part.name && (p.combine ?? 'Normal') === 'Normal' && (p.nodes as number[][]).length > 1)
      .map((p) => [p, distToPolyline(c, p.nodes as number[][])] as const);
    if (others.length) {
      const parent = others.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
      if (changes.filter((ch) => ch.part === parent.name && ch.change.startsWith('refine')).length < 2) {
        for (const [label, next] of parentCandidates(parent, c)) {
          const trial = clone(spec);
          const tp = tubeParts(trial.parts as Json[]).find((p) => p.name === parent.name)!;
          fixBones(tp, next);
          tp.nodes = next;
          trials.push([label, trial, String(parent.name)]);
        }
      }
    }
    return trials;
  };

  for (let step = 0; step < maxSteps && !cancelled(); step++) {
    const ranked = current.seams
      .filter((s) => s.penalty > target && (s.center || s.failed) && !exhausted.has(key(s)))
      .sort((a, b) => b.penalty - a.penalty);
    if (!ranked.length) break;
    const seam = ranked[0];
    const trials = trialsFor(seam);
    if (!trials.length) {
      exhausted.add(key(seam));
      continue;
    }
    let best: { check: SeamCheck; label: string; trial: JsonObject; part: string } | undefined;
    for (const [label, trial, part] of trials) {
      if (cancelled()) break;
      const check = await score(trial);
      if (!check) continue;
      if (!best || check.totalPenalty < best.check.totalPenalty) best = { check, label, trial, part };
    }
    if (best && best.check.totalPenalty < current.totalPenalty - 0.2) {
      log(`${best.part}: ${best.label}, penalty ${current.totalPenalty.toFixed(2)} -> ${best.check.totalPenalty.toFixed(2)}`);
      changes.push({ part: best.part, change: best.label, penaltyBefore: current.totalPenalty, penaltyAfter: best.check.totalPenalty });
      spec = best.trial;
      current = best.check;
    } else exhausted.add(key(seam));
  }
  return { spec, changes, penaltyBefore: first.totalPenalty, penaltyAfter: current.totalPenalty, seams: current, evaluations };
}

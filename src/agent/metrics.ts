// Numbers about a generated mesh (and its rig and clips), so an agent gets measurements
// as well as pictures. After upstream Dust3D's tools/agent_modeling/dust3d_agent/metrics.py
// (MIT), computed from the engine's buffers instead of an exported file.

import type { AnimationClipData, RigData } from '../engine/protocol.ts';

export interface MeshMetrics {
  triangles: number;
  vertices: number;
  bboxMin: number[];
  bboxMax: number[];
  size: number[];
  islands: number;
  openEdges: number;
  nonManifoldEdges: number;
  signedVolume: number;
  sliverTriangles: number;
  /** median distance from a vertex's mirror image (x -> -x) to the mesh, over the diagonal: ~0 when symmetric */
  asymmetry: number;
  warnings: string[];
}

export interface RigMetrics {
  bones: string[];
  /** triangle corners bound to nothing (they follow the root) */
  unweightedCorners: number;
  bonesWithoutVertices: string[];
}

export interface ClipMetrics {
  name: string;
  duration: number;
  loop: boolean;
  frames: number;
  /** the farthest any vertex moves from the rest pose, over the model's diagonal */
  maxVertexMotion: number;
  /** the lowest point reached, over the diagonal (rigged models stand on y = 0) */
  minY: number;
  typicalFrameStep: number;
  maxFrameStep: number;
  /** a loop: how far its last frame is from its first, over the diagonal */
  loopSeam?: number;
}

const round = (v: number, digits = 4) => Number(v.toFixed(digits));

/** Welded vertex indices for unindexed corners (corners at the same position share one). */
function weld(positions: Float32Array): { index: Uint32Array; count: number; first: number[] } {
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  const map = new Map<string, number>();
  const corners = positions.length / 3;
  const index = new Uint32Array(corners);
  const first: number[] = [];
  for (let c = 0; c < corners; c++) {
    const key = `${bits[c * 3]},${bits[c * 3 + 1]},${bits[c * 3 + 2]}`;
    let id = map.get(key);
    if (id === undefined) {
      id = first.length;
      map.set(key, id);
      first.push(c);
    }
    index[c] = id;
  }
  return { index, count: first.length, first };
}

export function meshMetrics(positions: Float32Array): MeshMetrics {
  const warnings: string[] = [];
  const triangles = positions.length / 9;
  const { index, count, first } = weld(positions);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) {
    lo[k] = Math.min(lo[k], positions[i + k]);
    hi[k] = Math.max(hi[k], positions[i + k]);
  }
  if (!triangles) return { triangles: 0, vertices: 0, bboxMin: [], bboxMax: [], size: [], islands: 0, openEdges: 0, nonManifoldEdges: 0, signedVolume: 0, sliverTriangles: 0, asymmetry: 0, warnings: ['the mesh is empty'] };
  const size = hi.map((h, k) => h - lo[k]);
  const diag = Math.hypot(size[0], size[1], size[2]) || 1e-9;

  // edges: open (one triangle) and non-manifold (more than two)
  const edgeCount = new Map<number, number>();
  const parent = new Int32Array(count).map((_, i) => i);
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  let volume = 0;
  let slivers = 0;
  const v = (c: number) => [positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]];
  for (let t = 0; t < triangles; t++) {
    const [a, b, c] = [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]];
    if (a === b || b === c || a === c) continue;
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      const key = x < y ? x * count + y : y * count + x;
      edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
    }
    parent[find(b)] = find(a);
    parent[find(c)] = find(a);
    const [p0, p1, p2] = [v(t * 3), v(t * 3 + 1), v(t * 3 + 2)];
    // signed volume: positive for a closed, outward-facing mesh
    volume += (p0[0] * (p1[1] * p2[2] - p1[2] * p2[1]) - p0[1] * (p1[0] * p2[2] - p1[2] * p2[0]) + p0[2] * (p1[0] * p2[1] - p1[1] * p2[0])) / 6;
    // slivers (smallest angle under 3 degrees): usually unions Dust3D could not bridge
    const angle = (o: number[], x: number[], y: number[]) => {
      const u = [x[0] - o[0], x[1] - o[1], x[2] - o[2]];
      const w = [y[0] - o[0], y[1] - o[1], y[2] - o[2]];
      const d = Math.hypot(...u) * Math.hypot(...w);
      return d < 1e-20 ? 0 : (Math.acos(Math.max(-1, Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / d))) * 180) / Math.PI;
    };
    if (Math.min(angle(p0, p1, p2), angle(p1, p2, p0), angle(p2, p0, p1)) < 3) slivers++;
  }
  let open = 0;
  let nonManifold = 0;
  for (const n of edgeCount.values()) {
    if (n === 1) open++;
    else if (n > 2) nonManifold++;
  }
  const roots = new Set<number>();
  for (let i = 0; i < triangles * 3; i++) roots.add(find(index[i]));

  // left/right symmetry about x = 0 (Dust3D mirrors about the origin)
  const step = Math.max(1, Math.floor(count / 1500));
  const distances: number[] = [];
  for (let i = 0; i < count; i += step) {
    const [x, y, z] = v(first[i]);
    let best = Infinity;
    for (let j = 0; j < count; j++) {
      const c = first[j] * 3;
      const d = (positions[c] + x) ** 2 + (positions[c + 1] - y) ** 2 + (positions[c + 2] - z) ** 2;
      if (d < best) best = d;
    }
    distances.push(Math.sqrt(best));
  }
  distances.sort((a, b) => a - b);
  const asymmetry = distances[Math.floor(distances.length / 2)] / diag;

  if (open) warnings.push(`mesh has ${open} open (boundary) edges: not watertight`);
  if (nonManifold) warnings.push(`mesh has ${nonManifold} non-manifold edges`);
  if (volume < 0) warnings.push('mesh encloses negative volume: surfaces are inside out');
  return {
    triangles,
    vertices: count,
    bboxMin: lo.map((x) => round(x)),
    bboxMax: hi.map((x) => round(x)),
    size: size.map((x) => round(x)),
    islands: roots.size,
    openEdges: open,
    nonManifoldEdges: nonManifold,
    signedVolume: round(volume, 6),
    sliverTriangles: slivers,
    asymmetry: round(asymmetry, 5),
    warnings,
  };
}

export function rigMetrics(rig: RigData): RigMetrics {
  const weights = new Float64Array(rig.bones.length);
  let unweighted = 0;
  const corners = rig.skinWeights.length / 4;
  for (let c = 0; c < corners; c++) {
    for (let k = 0; k < 4; k++) weights[rig.skinJoints[c * 4 + k]] += rig.skinWeights[c * 4 + k];
    // the engine binds an unweighted corner to bone 0 alone (the root)
    if (rig.skinJoints[c * 4] === 0 && rig.skinWeights[c * 4] === 1 && rig.bones[0]?.name === 'Root') unweighted++;
  }
  return {
    bones: rig.bones.map((b) => b.name),
    unweightedCorners: unweighted,
    bonesWithoutVertices: rig.bones.filter((b, i) => weights[i] < 1e-6 && b.name !== 'Root').map((b) => b.name),
  };
}

/** Skinned corner positions of one clip frame (rig space). */
export function posed(rest: Float32Array, rig: RigData, clip: AnimationClipData, frame: number, out: Float32Array) {
  const boneCount = rig.bones.length;
  const stride = 1 + boneCount * 16;
  // per bone: frame world x inverse bind (column-major)
  const skin = new Float64Array(boneCount * 16);
  for (let b = 0; b < boneCount; b++) {
    const w = clip.data.subarray(frame * stride + 1 + b * 16, frame * stride + 17 + b * 16);
    const inv = rig.boneMatrices.subarray(b * 32 + 16, b * 32 + 32);
    for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += w[k * 4 + row] * inv[col * 4 + k];
      skin[b * 16 + col * 4 + row] = s;
    }
  }
  const corners = rest.length / 3;
  for (let c = 0; c < corners; c++) {
    const [x, y, z] = [rest[c * 3], rest[c * 3 + 1], rest[c * 3 + 2]];
    let [ox, oy, oz] = [0, 0, 0];
    for (let k = 0; k < 4; k++) {
      const wgt = rig.skinWeights[c * 4 + k];
      if (!wgt) continue;
      const m = rig.skinJoints[c * 4 + k] * 16;
      ox += wgt * (skin[m] * x + skin[m + 4] * y + skin[m + 8] * z + skin[m + 12]);
      oy += wgt * (skin[m + 1] * x + skin[m + 5] * y + skin[m + 9] * z + skin[m + 13]);
      oz += wgt * (skin[m + 2] * x + skin[m + 6] * y + skin[m + 10] * z + skin[m + 14]);
    }
    out[c * 3] = ox;
    out[c * 3 + 1] = oy;
    out[c * 3 + 2] = oz;
  }
}

function maxDistance(a: Float32Array, b: Float32Array): number {
  let best = 0;
  for (let i = 0; i < a.length; i += 3) best = Math.max(best, (a[i] - b[i]) ** 2 + (a[i + 1] - b[i + 1]) ** 2 + (a[i + 2] - b[i + 2]) ** 2);
  return Math.sqrt(best);
}

/** Motion checks of one clip, on the rigged mesh (positions in rig space). */
export function clipMetrics(name: string, rest: Float32Array, rig: RigData, clip: AnimationClipData, diagonal: number, warnings: string[]): ClipMetrics {
  const d = Math.max(diagonal, 1e-9);
  // up to 24 frames, evenly through the clip
  const frames = Math.max(1, clip.frames);
  const picks = [...new Set(Array.from({ length: Math.min(24, frames) }, (_, i) => Math.round((i * (frames - 1)) / Math.max(1, Math.min(24, frames) - 1))))];
  const poses = picks.map((f) => {
    const out = new Float32Array(rest.length);
    posed(rest, rig, clip, f, out);
    return out;
  });
  let motion = 0;
  let minY = Infinity;
  for (const p of poses) {
    motion = Math.max(motion, maxDistance(p, rest));
    for (let i = 1; i < p.length; i += 3) minY = Math.min(minY, p[i]);
  }
  const steps = poses.slice(1).map((p, i) => maxDistance(p, poses[i]));
  const sorted = [...steps].sort((a, b) => a - b);
  const typical = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const biggest = sorted.length ? sorted[sorted.length - 1] : 0;
  const out: ClipMetrics = {
    name,
    duration: round(clip.duration, 3),
    loop: clip.loop,
    frames: clip.frames,
    maxVertexMotion: round(motion / d),
    minY: round(minY / d),
    typicalFrameStep: round(typical / d),
    maxFrameStep: round(biggest / d),
  };
  if (out.maxVertexMotion < 0.005) warnings.push(`animation ${JSON.stringify(name)} barely moves anything`);
  if (out.maxVertexMotion > 3) warnings.push(`animation ${JSON.stringify(name)} moves vertices very far (${out.maxVertexMotion.toFixed(1)}x the model size): likely a broken rig`);
  // a pop: one step much bigger than its neighbours
  steps.forEach((s, i) => {
    const near = [steps[i - 2], steps[i - 1], steps[i + 1], steps[i + 2]].filter((x) => x !== undefined) as number[];
    const ratio = s / Math.max(Math.max(0, ...near), 1e-9);
    if (s > 0.04 * d && ratio > 3) warnings.push(`animation ${JSON.stringify(name)} pops between sampled frames ${picks[i]} and ${picks[i + 1]} (${(s / d).toFixed(3)} of the model size)`);
  });
  if (clip.loop && poses.length > 1) {
    out.loopSeam = round(maxDistance(poses[0], poses[poses.length - 1]) / d);
    if (out.loopSeam > Math.max(0.02, typical / d * 3)) warnings.push(`looping animation ${JSON.stringify(name)} jumps where it wraps (${out.loopSeam.toFixed(3)} of the model size)`);
  }
  return out;
}

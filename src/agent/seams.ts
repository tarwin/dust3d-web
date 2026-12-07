// Seam (join) quality: how well Dust3D bridged every place where two parts were unioned.
// A port of upstream Dust3D's tools/agent_modeling/dust3d_agent/seams.py (MIT).
//
// After a union, the core's seam recombiner removes the jagged triangles along the
// intersection curve and bridges the two edge loops left on each side with a strip of
// triangles. With DUST3D_SEAM_REPORT set (the engine's probe generations), it prints one
// line per union:
//
//   SEAM_REPORT + tail 1 1,1,1,12,8,0,0.50,-0.47,0.11,...
//                |  |   \ per island: bridged, loops on each side, loop vertex counts, centre xyz, radius,
//                |  |     bridge triangles, smallest angle, biggest fan, widest span, loop edge lengths
//                |  joined component(s)
//                union (+) or difference (-)

export interface SeamIsland {
  bridged: boolean;
  loops: [number, number];
  loopVertices: [number, number];
  center: [number, number, number];
  radius: number;
  bridgeTriangles?: number;
  minAngle?: number;
  maxFan?: number;
  maxWidth?: number;
  loopEdge?: [number, number];
}

export interface SeamReport {
  method: string;
  /** joined component names (spaces as _, "~mirror" for a mirrored copy), | separated */
  part: string;
  islands: SeamIsland[];
  hard?: boolean;
  failed?: boolean;
}

export interface Seam {
  part: string;
  method: string;
  bridged: boolean;
  center?: [number, number, number];
  radius?: number;
  island?: SeamIsland;
  hard?: boolean;
  failed?: boolean;
  penalty: number;
  problems: string[];
}

export interface SeamCheck {
  seams: Seam[];
  bad: Seam[];
  /** the model's total: 0 is perfect */
  totalPenalty: number;
}

// Targets, calibrated upstream on the 129 bridged seams of the hand-made reference models
// (median fan 5, 95th percentile 8; median smallest angle 9.5 degrees).
const FAN_BAD = 8;
const MIN_ANGLE_BAD = 5;
const EDGE_RATIO_BAD = 4.5;
const WIDTH_RATIO_BAD = 1.35;
const NO_SEAM_PENALTY = 15; // a floating part is worse than any imperfect join
const FAILED_PENALTY = 40; // a failed boolean drops the part from the mesh

export function parseSeamReports(log: string): SeamReport[] {
  const out: SeamReport[] = [];
  for (const line of log.split('\n')) {
    if (!line.startsWith('SEAM_REPORT ')) continue;
    const tok = line.trim().split(/\s+/);
    if (tok.length >= 4 && tok[3] === 'hard') {
      out.push({ method: tok[1], part: tok[2], islands: [], hard: true });
      continue;
    }
    if (tok.length >= 4 && tok[3] === 'failed') {
      out.push({ method: tok[1], part: tok[2], islands: [], failed: true });
      continue;
    }
    if (tok.length < 4) continue;
    const n = Number(tok[3]);
    const islands: SeamIsland[] = tok.slice(4, 4 + n).map((t) => {
      const v = t.split(',').map(Number);
      const island: SeamIsland = {
        bridged: v[0] === 1,
        loops: [v[1], v[2]],
        loopVertices: [v[3], v[4]],
        center: [v[5], v[6], v[7]],
        radius: v.length > 8 ? v[8] : 0,
      };
      if (v.length >= 15) {
        Object.assign(island, { bridgeTriangles: Math.trunc(v[9]), minAngle: v[10], maxFan: Math.trunc(v[11]), maxWidth: v[12], loopEdge: [v[13], v[14]] });
      }
      return island;
    });
    out.push({ method: tok[1], part: tok[2], islands });
  }
  return out;
}

const round = (v: number, digits = 3) => Number(v.toFixed(digits));

/** 0 for a clean seam; grows with every defect. */
export function seamPenalty(island: SeamIsland, islandsInUnion = 1, shell = false): number {
  let p = islandsInUnion > 1 ? 5 : 0;
  if (!island.bridged) return round(p + 10); // nothing to score
  p += Math.max(0, (island.maxFan ?? 0) - 6);
  p += Math.max(0, 8 - (island.minAngle ?? 90)) * 0.3;
  const e = island.loopEdge ?? [1, 1];
  const ratio = Math.max(...e) / Math.max(Math.min(...e), 1e-9);
  if (!shell) p += Math.max(0, ratio - 2); // a stitched shell's root loop is mostly tiny across-the-thickness edges
  const widthRatio = (island.maxWidth ?? 0) / Math.max(island.radius, 1e-9);
  p += Math.max(0, widthRatio - 1.25) * 4;
  return round(p);
}

export function judgeSeam(island: SeamIsland, islandsInUnion = 1, shell = false): string[] {
  const why: string[] = [];
  if (!island.bridged) return [`not bridged (${island.loops[0]}/${island.loops[1]} edge loops)`];
  if (islandsInUnion > 1) why.push(`meets the parts before it in ${islandsInUnion} separate places`);
  if ((island.maxFan ?? 0) >= FAN_BAD) why.push(`fan: ${island.maxFan} bridge triangles share one vertex`);
  if ((island.minAngle ?? 90) < MIN_ANGLE_BAD) why.push(`sliver bridge triangle (${(island.minAngle ?? 0).toFixed(1)} deg)`);
  const e = island.loopEdge;
  if (e && !shell && Math.max(...e) > EDGE_RATIO_BAD * Math.max(Math.min(...e), 1e-9))
    why.push(`edge lengths on the two sides differ ${(Math.max(...e) / Math.max(Math.min(...e), 1e-9)).toFixed(1)}x (resolution mismatch)`);
  if ((island.maxWidth ?? 0) > WIDTH_RATIO_BAD * Math.max(island.radius, 1e-9))
    why.push(`bridge spans a wide gap (${(island.maxWidth ?? 0).toFixed(2)} vs seam radius ${island.radius.toFixed(2)}): stretched/pinched`);
  return why;
}

/** Scores every seam in a probe's seam report. shells: names of stitched-shell groups (no resolution check). */
export function scoreSeams(log: string, shells: Iterable<string> = []): SeamCheck {
  const shellSet = new Set(shells);
  const seams: Seam[] = [];
  for (const rep of parseSeamReports(log)) {
    if (rep.failed) {
      seams.push({
        part: rep.part, method: rep.method, bridged: false, failed: true, penalty: FAILED_PENALTY,
        problems: ['boolean failed, so Dust3D dropped it (coincident or grazing surfaces): move or resize it slightly'],
      });
      continue;
    }
    if (rep.hard) {
      seams.push({ part: rep.part, method: rep.method, bridged: false, hard: true, penalty: 0, problems: [] });
      continue;
    }
    if (!rep.islands.length) {
      seams.push({ part: rep.part, method: rep.method, bridged: false, penalty: NO_SEAM_PENALTY, problems: ['does not touch the parts before it (no seam)'] });
      continue;
    }
    const n = rep.islands.length;
    const shell = rep.part.split('|').some((name) => shellSet.has(name.split('~')[0]));
    for (const island of rep.islands) {
      seams.push({
        part: rep.part,
        method: rep.method,
        bridged: island.bridged,
        center: island.center.map((c) => round(c, 4)) as [number, number, number],
        radius: round(island.radius, 4),
        island,
        penalty: seamPenalty(island, n, shell),
        problems: judgeSeam(island, n, shell),
      });
    }
  }
  return { seams, bad: seams.filter((s) => s.problems.length), totalPenalty: round(seams.reduce((sum, s) => sum + s.penalty, 0)) };
}

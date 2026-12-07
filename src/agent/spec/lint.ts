// Static checks of a spec an agent should fix before building. A port of upstream
// Dust3D's lint_spec (tools/agent_modeling/dust3d_agent/spec.py, MIT). Lines starting
// "info:" or "advisory:" are notes, the rest are problems.

import { type Element, type ModelSpec, type Part, resolveFlatten, specGroups, specParts } from './model.ts';

export interface LintContext {
  /** bone names by rig type, in the template's order */
  rigs: Map<string, string[]>;
  /** animation types: their rig, and whether only kept for old documents */
  animationTypes: Record<string, { rig: string; alias?: boolean }>;
}

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const swapSide = (b: string) => b.replace(/Left/g, '\0').replace(/Right/g, 'Left').replace(/\0/g, 'Right');
const q = (s: string) => JSON.stringify(s);

export function lintSpec(spec: ModelSpec, context: LintContext): string[] {
  const w: string[] = [];
  let order: string[] = [];
  if (spec.rig) {
    const bones = context.rigs.get(spec.rig);
    if (!bones) return [`rig ${q(spec.rig)} is not one of ${[...context.rigs.keys()].join(', ')}`];
    order = bones;
  }
  const boneNames = new Set(order);
  const used = new Map<string, string[]>();
  const groups = specGroups(spec.elements);
  const mirroredMembers = new Set(groups.filter((g) => g.stitch === 'lines' && g.mirror).flatMap((g) => g.children.map((m) => m.name)));
  for (const ignored of spec.ignored) w.push(`info: ${ignored} is a feature of the upstream toolkit's game kit and has no effect here`);

  for (const g of groups) {
    if (g.stitch === 'lines') {
      const xs = (g.children as Part[]).flatMap((m) => m.nodes.map((n) => n[0]));
      if (g.mirror && Math.min(...xs) < -1e-3 && Math.max(...xs) > 1e-3) w.push(`stitch lines ${q(g.name)} is mirrored but crosses x=0`);
      const longest = Math.max(...(g.children as Part[]).map((m) => m.nodes.length));
      if (g.targetSegments && g.targetSegments < longest - 1)
        w.push(`advisory: stitch lines ${q(g.name)}: targetSegments ${g.targetSegments} is below the node count of its lines; detail will be lost`);
    }
    if (g.stitch === 'loops') {
      for (const m of g.children as Part[]) {
        const xs = m.nodes.map((n) => n[0]);
        if (!m.loop && Math.min(...xs) < -1e-3 && Math.max(...xs) > 1e-3)
          w.push(`stitch loop ${q(m.name)} is open but spans both sides; Dust3D mirrors open loops, so draw only one half (or make it closed)`);
      }
    }
  }

  // Parts in a wrap group are not joined by booleans (one surface is wrapped around them):
  // the seam and union-order checks do not apply to them.
  const wrapped = new Set<string>();
  const collectWrapped = (items: Element[], inside: boolean) => {
    for (const e of items) {
      if (e.kind === 'group') collectWrapped(e.children, inside || Object.keys(e.wrap).length > 0);
      else if (inside) wrapped.add(e.name);
    }
  };
  collectWrapped(spec.elements, false);
  for (const g of groups) {
    if (g.wrap.mode === 'cloth' && g.wrap.keep === false && !g.wrap.bindTo)
      w.push(`advisory: garment group ${q(g.name)} takes its skin weights from its own guide shapes; give it "bindTo": the body group, so the body stays inside it in every pose`);
    if (Object.keys(g.wrap).length && g.slot && g.combine !== 'Uncombined')
      w.push(`wrap group ${q(g.name)} has a slot but is combined with the model; make it "combine": "Uncombined" so the garment stays its own mesh`);
  }

  const parts = specParts(spec.elements);
  const tubes = parts.filter((p) => (p.target === 'Model' || p.target === 'ImportedModel') && p.combine !== 'Uncombined' && !wrapped.has(p.name));
  // Dust3D appends mirrored copies after all other parts: a part attached to one is joined before its support exists.
  const mirrored = tubes.filter((p) => p.mirror);
  for (const p of tubes) {
    if (p.mirror || p.nodes.every((n) => n[0] > -1e-3)) continue;
    for (const m of mirrored) {
      if (p.nodes.some((a) => m.nodes.some((b) => dist(a, [-b[0], b[1], b[2]]) < a[3] + b[3]))) {
        w.push(`part ${q(p.name)} attaches to the mirrored copy of ${q(m.name)} (x < 0). Dust3D unions mirrored copies last, so ${q(p.name)} is joined before its support exists; attach it on the +X side instead`);
        break;
      }
    }
  }

  // An Inversion (or, without autoOrder, an Uncombined part) in the middle of a list ends
  // the solid run: the parts after it are unioned apart from the body.
  const checkRuns = (items: Element[], owner: string) => {
    items.forEach((e, i) => {
      const after = items.slice(i + 1).filter((x) => x.combine === 'Normal').map((x) => x.name);
      if (e.combine === 'Uncombined' && !spec.autoOrder && after.length)
        w.push(`part ${q(e.name)} (Uncombined) in ${owner} is followed by solid parts (${after.slice(0, 4).join(', ')}); they form a separate run that is unioned apart from the body. Move Uncombined parts to the end (autoOrder does this)`);
      if (e.combine === 'Inversion' && after.length)
        w.push(`part ${q(e.name)} (Inversion) in ${owner} is followed by solid parts (${after.slice(0, 4).join(', ')}); they form a separate run that is unioned apart from the body. Put the carved part and its Inversion parts in their own group, or move the Inversion parts to the end`);
    });
    for (const e of items) if (e.kind === 'group' && !e.stitch && !Object.keys(e.wrap).length) checkRuns(e.children, `group ${q(e.name)}`);
  };
  checkRuns(spec.elements, 'the model');

  // Scale steps at joins: a limb far thinner than the part it lands on fans at the seam.
  tubes.forEach((p, i) => {
    if (i === 0 || p.nodes.length < 2 || p.hard) return;
    const first = p.nodes[0];
    let best: [number, Part, number[]] | undefined;
    for (const other of tubes.slice(0, i)) for (const n of other.nodes) {
      const d = dist(first, n);
      if (!best || d < best[0]) best = [d, other, n];
    }
    if (best && best[0] < best[2][3] + first[3] && first[3] * 3 < best[2][3])
      w.push(`advisory: part ${q(p.name)} (radius ${first[3].toFixed(3)}) joins ${q(best[1].name)} (radius ${best[2][3].toFixed(3)}) more than 3x thinner; give it a flared base (thigh, shoulder, ear base) or the seam will fan`);
  });

  for (const p of parts) {
    w.push(...resolveFlatten(p).notes);
    const xs = p.nodes.map((n) => n[0]);
    if (p.mirror) {
      if (Math.min(...xs) < 0 && Math.max(...xs) > 0) w.push(`part ${q(p.name)} is mirrored but crosses x=0; mirrored copies will overlap`);
      if (xs.every((x) => Math.abs(x) < 1e-4)) w.push(`part ${q(p.name)} is mirrored but lies on x=0; mirror is redundant`);
    }
    for (let i = 0; i + 1 < p.nodes.length; i++) if (dist(p.nodes[i], p.nodes[i + 1]) < 1e-5) w.push(`part ${q(p.name)} has two coincident consecutive nodes`);
    for (let i = 0; i < p.bones.length; i++) {
      const b = p.bones[i];
      if (!b) continue;
      if (!spec.rig) {
        w.push(`part ${q(p.name)} assigns bone ${q(b)} but the spec has no rig`);
        break;
      }
      if (!boneNames.has(b)) {
        w.push(`part ${q(p.name)}: bone ${q(b)} is not in the ${spec.rig} rig (valid: ${order.join(', ')})`);
        continue;
      }
      // Left bones belong on +X, Right on -X
      const [a, c] = [p.nodes[i], p.nodes[(i + 1) % p.nodes.length]];
      const mx = (a[0] + c[0]) / 2;
      if (b.includes('Left') && mx < -1e-3) w.push(`part ${q(p.name)}: bone ${q(b)} is on -X but Left is +X in Dust3D's frame`);
      if (b.includes('Right') && mx > 1e-3) w.push(`part ${q(p.name)}: bone ${q(b)} is on +X but Right is -X in Dust3D's frame`);
      used.set(b, [...(used.get(b) ?? []), p.name]);
      if (p.mirror || mirroredMembers.has(p.name)) used.set(swapSide(b), [...(used.get(swapSide(b)) ?? []), `${p.name}(mirror)`]);
    }
  }

  if (spec.rig) {
    const missing = order.filter((b) => b !== 'Root' && !used.has(b));
    if (missing.length) w.push(`info: ${spec.rig} bones with no geometry (fine if the creature lacks them): ${missing.join(', ')}`);
    const valid = Object.entries(context.animationTypes).filter(([, t]) => t.rig === spec.rig && !t.alias).map(([name]) => name);
    for (const a of spec.animations) {
      const known = context.animationTypes[a.type];
      if (!known || known.rig !== spec.rig) w.push(`animation ${q(a.type)} is not valid for the ${spec.rig} rig (valid: ${valid.join(', ')})`);
    }
  } else if (spec.animations.length) {
    w.push('animations given but no rig; they will not play');
  }

  for (const p of parts) {
    if (!p.interpolate && !p.hard && new Set(p.bones.filter(Boolean)).size > 1)
      w.push(`advisory: part ${q(p.name)} has interpolate false but spans several bones; with no extra rings it bends only at its own nodes`);
    if (p.mirror && !p.disabled && p.combine === 'Uncombined') {
      const touching = p.nodes.filter((n) => Math.abs(n[0]) <= n[3] * 1.02);
      if (touching.length)
        w.push(`advisory: mirrored uncombined part ${q(p.name)} has ${touching.length} node(s) within their radius of the x=0 plane; the two halves overlap and can leave non-manifold edges. Move it off the midline (|x| > radius) or make it a single unmirrored part at x=0`);
    }
  }
  return w;
}

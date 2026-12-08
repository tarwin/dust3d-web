// What an agent can do in an open Dust3D Web tab: the handlers behind the tools of the
// dust3d-web MCP server (mcp/). The server forwards each call over its local WebSocket
// (link.ts) and returns the result as is.

import { EditorDocument } from '../document/document.ts';
import { serializeSnapshotXml } from '../document/snapshot.ts';
import type { MeshBuffers, RigData } from '../engine/protocol.ts';
import { rigTemplates } from '../rig-templates.ts';
import { type ClipMetrics, clipMetrics, meshMetrics, posed, rigMetrics } from './metrics.ts';
import { type Bone, type Marker, VIEW_NAMES, type ViewName, renderCloseUps, renderStrip, renderViews } from './render.ts';
import { type SeamCheck, scoreSeams } from './seams.ts';
import { compileSpec } from './spec/compile.ts';
import { decompileSnapshot } from './spec/decompile.ts';
import { lintSpec } from './spec/lint.ts';
import { type JsonObject, type ModelSpec, SpecError, parseSpec, specGroups } from './spec/model.ts';
import { applyVariant } from './spec/variant.ts';
import { tuneSeams } from './tune.ts';

/** What the tools need from the app (the controller's agentHost, and the engine). */
export interface Host {
  doc(): EditorDocument;
  mesh(): Promise<{ status: 0 | 1 | 2; log: string; mesh: MeshBuffers }>;
  rigged(): Promise<{ positions: Float32Array; rig: RigData } | undefined>;
  clip(animationId: string): Promise<{ clip: import('../engine/protocol.ts').AnimationClipData; rig: RigData; positions: Float32Array }>;
  replaceDocument(next: EditorDocument): void;
  glb(animationId?: string): Promise<Uint8Array>;
  markSaved(): void;
  probe(xml: string): Promise<{ status: 0 | 1 | 2; engineMs: number; log: string; positions: Float32Array; seams: string }>;
  animationTypes(): Record<string, import('../engine/protocol.ts').AnimationTypeInfo>;
}

export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' };

export interface ToolResult {
  content: Content[];
  isError?: boolean;
  /** a file for the server to write (export_file) */
  file?: { data: string; ext: string };
}

type Args = Record<string, unknown>;

class ToolError extends Error {}

// ---------------------------------------------------------------------------------
// Helpers

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const text = (t: string): Content => ({ type: 'text', text: t });
const image = (png: Uint8Array): Content => ({ type: 'image', data: toBase64(png), mimeType: 'image/png' });
const json = (v: unknown) => JSON.stringify(v, null, 1);
const round = (v: number, d = 3) => Number(v.toFixed(d));

function lintContext(host: Host) {
  return { rigs: new Map([...rigTemplates].map(([type, t]) => [type, t.bones.map((b) => b.name)])), animationTypes: host.animationTypes() };
}

const assetIdsOf = (doc: EditorDocument) => new Set(doc.assets.map((a) => /\{[^}]+\}/.exec(a.name)?.[0] ?? '').filter(Boolean));

function docName(doc: EditorDocument) {
  return doc.name.replace(/\.ds3$/i, '') || 'model';
}

/** The open document as a spec. */
function currentSpec(host: Host) {
  const doc = host.doc();
  return decompileSnapshot(doc.snapshot, docName(doc));
}

function shellsOf(spec: ModelSpec) {
  return specGroups(spec.elements).filter((g) => g.stitch).map((g) => g.name);
}

function parse(data: unknown, files?: Map<string, Uint8Array>): ModelSpec {
  try {
    return parseSpec(data, files ? { hasFile: (p) => files.has(p) || p.startsWith('asset:') } : {});
  } catch (error) {
    if (error instanceof SpecError) throw new ToolError(`spec error: ${error.message}`);
    throw error;
  }
}

/** Seams of a spec, from a full generation in a cache of its own. */
async function probeSpec(host: Host, spec: ModelSpec, doc: EditorDocument): Promise<{ check: SeamCheck; positions: Float32Array; status: number; log: string } | undefined> {
  const { snapshot } = compileSpec(spec, { origin: doc.origin, assetIds: assetIdsOf(doc) });
  const probe = await host.probe(serializeSnapshotXml(snapshot, { includeInternal: true }));
  if (probe.status === 0) return undefined;
  return { check: scoreSeams(probe.seams, shellsOf(spec)), positions: probe.positions, status: probe.status, log: probe.log };
}

async function probeDocument(host: Host) {
  const doc = host.doc();
  const probe = await host.probe(serializeSnapshotXml(doc.snapshot, { includeInternal: true }));
  const { spec } = currentSpec(host);
  let shells: string[] = [];
  try {
    shells = shellsOf(parseSpec(spec));
  } catch {
    // seams are still scored, only without the stitched-shell allowance
  }
  return { probe, check: scoreSeams(probe.seams, shells) };
}

function seamLines(check: SeamCheck, limit = 12): string[] {
  const out = [`seams: ${check.seams.length}, total penalty ${check.totalPenalty} (0 is perfect), ${check.bad.length} with problems`];
  const worst = [...check.seams].filter((s) => s.penalty > 0 || s.problems.length).sort((a, b) => b.penalty - a.penalty).slice(0, limit);
  for (const s of worst) {
    const at = s.center ? ` at (${s.center.map((c) => round(c)).join(', ')}) r ${round(s.radius ?? 0)}` : '';
    out.push(`  ${s.part.replace(/\|/g, ' + ')}${at}: penalty ${s.penalty}${s.problems.length ? ` — ${s.problems.join('; ')}` : ''}`);
  }
  return out;
}

function meshLines(positions: Float32Array): string[] {
  const m = meshMetrics(positions);
  const out = [
    `mesh: ${m.triangles} triangles, ${m.vertices} vertices, ${m.islands} separate piece(s), size ${m.size.join(' x ')} (x y z), asymmetry ${m.asymmetry}`,
  ];
  if (m.sliverTriangles) out.push(`  ${m.sliverTriangles} sliver triangles`);
  for (const w of m.warnings) out.push(`  warning: ${w}`);
  return out;
}

/** A rig as segments in the rig's space: each bone's head to its children's heads; a leaf gets a short stub. */
function bonesOf(rig: RigData): Bone[] {
  const heads = rig.bones.map((_, i) => [rig.boneMatrices[i * 32 + 12], rig.boneMatrices[i * 32 + 13], rig.boneMatrices[i * 32 + 14]] as [number, number, number]);
  const index = new Map(rig.bones.map((b, i) => [b.name, i]));
  const out: Bone[] = [];
  rig.bones.forEach((b, i) => {
    const children = rig.bones.map((c, j) => (c.parent === b.name ? j : -1)).filter((j) => j >= 0);
    for (const j of children) out.push({ head: heads[i], tail: heads[j] });
    if (!children.length) {
      const p = index.get(b.parent);
      if (p === undefined) return;
      const d = [heads[i][0] - heads[p][0], heads[i][1] - heads[p][1], heads[i][2] - heads[p][2]];
      out.push({ head: heads[i], tail: [heads[i][0] + d[0] * 0.3, heads[i][1] + d[1] * 0.3, heads[i][2] + d[2] * 0.3] });
    }
  });
  return out;
}

function seamMarkers(check: SeamCheck): Marker[] {
  return check.seams
    .filter((s) => s.center && s.radius)
    .map((s) => ({
      at: s.center!,
      radius: Math.max(s.radius!, 0.01),
      color: s.penalty >= 5 ? '#ff3b30' : s.penalty > 1 ? '#ffb020' : '#34c759',
      label: `${s.part.replace(/\|/g, '+')} (${s.penalty})`,
    }));
}

function findAnimation(doc: EditorDocument, nameOrId: unknown): string {
  const key = String(nameOrId ?? '');
  const all = [...doc.snapshot.animations.values()];
  const found = all.find((a) => a.id === key) ?? all.find((a) => a.name === key) ?? all.find((a) => a.type === key);
  if (!found) throw new ToolError(`no animation ${JSON.stringify(key)}; the document has: ${all.map((a) => a.name || a.type).join(', ') || 'none'}`);
  return found.id;
}

function filesOf(args: Args): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const raw = args.files as Record<string, string> | undefined;
  for (const [path, data] of Object.entries(raw ?? {})) files.set(path, fromBase64(data));
  return files;
}

function refuseUnsaved(host: Host, args: Args, what: string) {
  const doc = host.doc();
  if (doc.modified && args.force !== true)
    throw new ToolError(`${doc.name} has unsaved changes. ${what} would discard them: export it first (export_file), or pass force: true if the user agrees to lose them.`);
}

// ---------------------------------------------------------------------------------
// Building

async function build(host: Host, data: JsonObject, files: Map<string, Uint8Array>, args: Args): Promise<ToolResult> {
  const model = parse(data, files);
  const mode = args.mode === 'new' ? 'new' : 'replace';
  if (mode === 'new') refuseUnsaved(host, args, 'Starting a new document');
  let doc = host.doc();
  if (mode === 'new') {
    doc = new EditorDocument(undefined, [], `${model.name}.ds3`);
  }
  let compiled;
  try {
    compiled = compileSpec(model, { origin: mode === 'replace' ? doc.origin : undefined, files, assetIds: assetIdsOf(doc) });
  } catch (error) {
    if (error instanceof SpecError) throw new ToolError(`spec error: ${error.message}`);
    throw error;
  }
  if (mode === 'new') {
    doc.addAssets(compiled.assets);
    doc.snapshot = compiled.snapshot;
    host.replaceDocument(doc);
  } else {
    doc.addAssets(compiled.assets);
    doc.replaceSnapshot(compiled.snapshot);
  }
  const lines: string[] = [];
  const lint = lintSpec(model, lintContext(host));
  const result = await host.mesh();
  lines.push(`built ${model.name} (${mode === 'new' ? 'new document' : 'replaced the open document; undo restores it'}): generation ${['failed', 'ok', 'partly failed'][result.status]}${result.log ? `: ${result.log}` : ''}`);
  if (model.ignored.length) lines.push(`ignored (no effect in this engine): ${model.ignored.join(', ')}`);
  if (lint.length) lines.push('lint:', ...lint.map((l) => `  ${l}`));
  const content: Content[] = [];
  if (result.mesh.positions.length) {
    lines.push(...meshLines(result.mesh.positions));
    const probe = await probeSpec(host, model, doc);
    if (probe) lines.push(...seamLines(probe.check, 8));
    if (args.render !== false) content.push(image(await renderViews(result.mesh, { size: Number(args.size) || 320, title: model.name })));
  }
  return { content: [text(lines.join('\n')), ...content] };
}

// ---------------------------------------------------------------------------------
// The tools

type Handler = (host: Host, args: Args) => Promise<ToolResult>;

export const tools: Record<string, Handler> = {
  async get_status(host) {
    const doc = host.doc();
    const s = doc.snapshot;
    const result = await host.mesh();
    const info = {
      document: doc.name,
      modified: doc.modified,
      parts: s.parts.size,
      nodes: s.nodes.size,
      rig: s.canvas.rigType || 'None',
      animations: [...s.animations.values()].map((a) => ({ name: a.name, type: a.type })),
      triangles: result.mesh.positions.length / 9,
      generation: ['failed', 'ok', 'partly failed'][result.status],
      canUndo: doc.canUndo,
      canRedo: doc.canRedo,
      url: location.href,
      appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
    };
    return { content: [text(json(info))] };
  },

  async get_model(host, args) {
    const doc = host.doc();
    if (args.format === 'xml') return { content: [text(serializeSnapshotXml(doc.snapshot))] };
    const { spec, warnings } = currentSpec(host);
    const out = [json(spec)];
    if (warnings.length) out.push(`notes (what the spec does not keep; build_model from it would lose these):\n${warnings.map((w) => `  ${w}`).join('\n')}`);
    return { content: [text(out.join('\n\n'))] };
  },

  async build_model(host, args) {
    if (!args.spec || typeof args.spec !== 'object') throw new ToolError('spec (a JSON object) is required');
    return build(host, args.spec as JsonObject, filesOf(args), args);
  },

  async patch_model(host, args) {
    const variant = args.patch as JsonObject | undefined;
    if (!variant || typeof variant !== 'object') throw new ToolError('patch (a JSON object of variant operations) is required');
    const { spec, warnings } = currentSpec(host);
    if (warnings.length && args.force !== true)
      throw new ToolError(`the open document has things a spec cannot keep, so rebuilding it would lose them:\n${warnings.map((w) => `  ${w}`).join('\n')}\nPass force: true to patch anyway.`);
    let next: JsonObject;
    try {
      next = applyVariant(spec, variant, docName(host.doc()));
    } catch (error) {
      if (error instanceof SpecError) throw new ToolError(`patch error: ${error.message}`);
      throw error;
    }
    return build(host, next, filesOf(args), { ...args, mode: 'replace' });
  },

  async render_views(host, args) {
    const views = ((args.views as string[] | undefined) ?? ['front', 'left', 'top', 'three_quarter']).filter((v): v is ViewName => VIEW_NAMES.includes(v as ViewName));
    if (!views.length) throw new ToolError(`views: any of ${VIEW_NAMES.join(', ')}`);
    const size = Math.min(1024, Math.max(128, Number(args.size) || 384));
    const result = await host.mesh();
    if (!result.mesh.positions.length) throw new ToolError('the mesh is empty');
    let mesh = { positions: result.mesh.positions, colors: result.mesh.colors };
    let markers: Marker[] = [];
    let bones: Bone[] = [];
    const notes: string[] = [];
    if (args.bones) {
      const rigged = await host.rigged();
      if (rigged) {
        mesh = { positions: rigged.positions, colors: result.mesh.colors };
        bones = bonesOf(rigged.rig);
      } else notes.push('bones: the model is not rigged (no rig type, or no bones assigned)');
    }
    if (args.seams) {
      if (bones.length) notes.push('seams: not drawn together with bones (the rigged mesh is in another space)');
      else {
        const { check } = await probeDocument(host);
        markers = seamMarkers(check);
        notes.push('seam markers: green clean, amber imperfect, red bad');
      }
    }
    const png = await renderViews(mesh, { views, size, wireframe: args.wireframe === true, markers, bones, title: docName(host.doc()) });
    return { content: [image(png), ...(notes.length ? [text(notes.join('\n'))] : [])] };
  },

  async inspect_model(host, args) {
    const doc = host.doc();
    const lines: string[] = [];
    const { spec, warnings } = currentSpec(host);
    let model: ModelSpec | undefined;
    try {
      model = parseSpec(spec);
    } catch (error) {
      lines.push(`the document does not read as a spec: ${(error as Error).message}`);
    }
    if (model) {
      const lint = lintSpec(model, lintContext(host));
      lines.push(lint.length ? `lint:\n${lint.map((l) => `  ${l}`).join('\n')}` : 'lint: clean');
    }
    if (warnings.length) lines.push(`not representable as a spec:\n${warnings.map((w) => `  ${w}`).join('\n')}`);
    const result = await host.mesh();
    lines.push(`generation: ${['failed', 'ok', 'partly failed'][result.status]}${result.log ? `: ${result.log}` : ''}`);
    if (result.mesh.positions.length) {
      lines.push(...meshLines(result.mesh.positions));
      const { check } = await probeDocument(host);
      lines.push(...seamLines(check));
    }
    if ((doc.snapshot.canvas.rigType || 'None') !== 'None') {
      const rigged = await host.rigged();
      if (!rigged) lines.push('rig: not rigged yet (assign bones to edges)');
      else {
        const r = rigMetrics(rigged.rig);
        lines.push(`rig: ${r.bones.length} bones; ${r.unweightedCorners} triangle corners follow only the root${r.bonesWithoutVertices.length ? `; bones moving nothing: ${r.bonesWithoutVertices.join(', ')}` : ''}`);
        if (args.animations !== false && doc.snapshot.animations.size) {
          const m = meshMetrics(rigged.positions);
          const diagonal = Math.hypot(...m.size);
          const warn: string[] = [];
          const clips: ClipMetrics[] = [];
          for (const a of doc.snapshot.animations.values()) {
            try {
              const { clip, rig, positions } = await host.clip(a.id);
              clips.push(clipMetrics(a.name || a.type, positions, rig, clip, diagonal, warn));
            } catch (error) {
              warn.push(`animation ${a.name || a.type}: ${(error as Error).message}`);
            }
          }
          lines.push('animations (distances over the model diagonal):');
          for (const c of clips) lines.push(`  ${c.name}: ${c.duration}s${c.loop ? ' loop' : ''}, max motion ${c.maxVertexMotion}, lowest y ${c.minY}, frame step ${c.typicalFrameStep} (max ${c.maxFrameStep})${c.loopSeam !== undefined ? `, loop seam ${c.loopSeam}` : ''}`);
          for (const w of warn) lines.push(`  warning: ${w}`);
        }
      }
    }
    return { content: [text(lines.join('\n'))] };
  },

  async check_seams(host, args) {
    const { probe, check } = await probeDocument(host);
    if (probe.status === 0) throw new ToolError(`generation failed: ${probe.log}`);
    const content: Content[] = [text(seamLines(check, 40).join('\n'))];
    if (args.closeups !== false) {
      const spots = seamMarkers(check)
        .map((m, i) => ({ m, p: check.seams.filter((s) => s.center && s.radius)[i].penalty }))
        .sort((a, b) => b.p - a.p)
        .slice(0, Number(args.max_closeups) || 8)
        .map(({ m }) => m);
      if (spots.length) {
        const doc = host.doc();
        content.push(image(await renderCloseUps({ positions: probe.positions }, spots, { title: `${docName(doc)}: worst seams first` })));
      }
    }
    return { content };
  },

  async tune_seams(host, args) {
    const doc = host.doc();
    const { spec, warnings } = currentSpec(host);
    if (warnings.length && args.force !== true)
      throw new ToolError(`the open document has things a spec cannot keep, so applying a tuned rebuild would lose them:\n${warnings.map((w) => `  ${w}`).join('\n')}\nPass force: true to tune anyway.`);
    const evaluate = async (s: JsonObject) => {
      const m = parseSpec(s);
      return (await probeSpec(host, m, doc))?.check;
    };
    const log: string[] = [];
    const result = await tuneSeams(spec, evaluate, {
      maxSteps: Math.min(40, Number(args.max_steps) || 12),
      target: Number(args.target) || 0.5,
      log: (l) => log.push(l),
    });
    const lines = [`seam penalty ${result.penaltyBefore} -> ${result.penaltyAfter} after ${result.evaluations} trial generations`];
    if (result.changes.length) lines.push('changes:', ...result.changes.map((c) => `  ${c.part}: ${c.change} (${c.penaltyBefore} -> ${c.penaltyAfter})`));
    else lines.push('no edit improved the seams');
    const apply = args.apply !== false && result.changes.length > 0;
    if (apply) {
      const compiled = compileSpec(parseSpec(result.spec), { origin: doc.origin, assetIds: assetIdsOf(doc) });
      doc.replaceSnapshot(compiled.snapshot);
      await host.mesh();
      lines.push('applied to the open document (undo reverts it)');
    } else if (result.changes.length) lines.push('not applied (apply: false); the tuned spec follows', json(result.spec));
    lines.push(...seamLines(result.seams, 8).slice(1).map((l) => `remaining:${l}`));
    return { content: [text(lines.join('\n'))] };
  },

  async list_rigs(host, args) {
    const types = host.animationTypes();
    const only = args.rig ? String(args.rig) : undefined;
    const out = [...rigTemplates.values()]
      .filter((t) => !only || t.type === only)
      .map((t) => ({
        rig: t.type,
        description: t.description,
        bones: t.bones.map((b) => ({ name: b.name, parent: b.parent || undefined })),
        animations: Object.entries(types)
          .filter(([, a]) => a.rig === t.type && !a.alias)
          .map(([type, a]) => ({
            type,
            duration: a.duration,
            loop: a.loop,
            params: Object.fromEntries(a.parameters.map((p) => [p.name, { default: p.default, min: p.min, max: p.max }])),
          })),
      }));
    if (!out.length) throw new ToolError(`no rig ${only}; rigs: ${[...rigTemplates.keys()].join(', ')}`);
    return { content: [text(json(out))] };
  },

  async render_animation(host, args) {
    const doc = host.doc();
    const id = findAnimation(doc, args.animation);
    const animation = doc.snapshot.animations.get(id)!;
    const { clip, rig, positions } = await host.clip(id);
    const count = Math.min(12, Math.max(2, Number(args.frames) || 8));
    const result = await host.mesh();
    const frames = Array.from({ length: count }, (_, i) => {
      const f = Math.round((i * (clip.frames - (clip.loop ? 0 : 1))) / count) % clip.frames;
      const out = new Float32Array(positions.length);
      posed(positions, rig, clip, f, out);
      const time = clip.data[f * (1 + rig.bones.length * 16)];
      return { positions: out, label: `t ${time.toFixed(2)}s` };
    });
    const view = VIEW_NAMES.includes(args.view as ViewName) ? (args.view as ViewName) : 'left';
    const png = await renderStrip(frames, result.mesh.colors.length === positions.length / 3 * 4 ? result.mesh.colors : undefined, {
      view,
      size: Math.min(512, Math.max(128, Number(args.size) || 240)),
      title: `${animation.name || animation.type} (${animation.type}), ${clip.duration.toFixed(2)}s${clip.loop ? ' loop' : ''}, ${view} view`,
    });
    return { content: [image(png)] };
  },

  async export_file(host, args) {
    const format = args.format === 'glb' ? 'glb' : 'ds3';
    const doc = host.doc();
    if (format === 'ds3') {
      const bytes = doc.toDs3();
      host.markSaved();
      return { content: [text(`${doc.name}: ${bytes.length} bytes`)], file: { data: toBase64(bytes), ext: 'ds3' } };
    }
    const animationId = args.animation ? findAnimation(doc, args.animation) : undefined;
    const bytes = await host.glb(animationId);
    return { content: [text(`${docName(doc)}.glb: ${bytes.length} bytes`)], file: { data: toBase64(bytes), ext: 'glb' } };
  },

  async open_file(host, args) {
    refuseUnsaved(host, args, 'Opening a file');
    const data = fromBase64(String(args.data ?? ''));
    const name = String(args.name || 'model.ds3');
    let next: EditorDocument;
    try {
      next = EditorDocument.fromDs3(data, name);
    } catch (error) {
      throw new ToolError(`${name}: ${(error as Error).message}`);
    }
    host.replaceDocument(next);
    const result = await host.mesh();
    return { content: [text(`opened ${name}: ${next.snapshot.parts.size} parts, ${result.mesh.positions.length / 9} triangles`)] };
  },

  async new_document(host, args) {
    refuseUnsaved(host, args, 'Starting a new document');
    host.replaceDocument(new EditorDocument(undefined, [], `${String(args.name || 'untitled').replace(/\.ds3$/i, '')}.ds3`));
    return { content: [text('new empty document')] };
  },

  async undo(host) {
    const doc = host.doc();
    if (!doc.canUndo) throw new ToolError('nothing to undo');
    doc.undo();
    await host.mesh();
    return { content: [text(`undone; can undo ${doc.canUndo ? 'more' : 'no more'}`)] };
  },

  async redo(host) {
    const doc = host.doc();
    if (!doc.canRedo) throw new ToolError('nothing to redo');
    doc.redo();
    await host.mesh();
    return { content: [text('redone')] };
  },
};

export async function callTool(host: Host, name: string, args: Args): Promise<ToolResult> {
  const handler = tools[name];
  if (!handler) return { content: [text(`unknown tool ${name}`)], isError: true };
  try {
    return await handler(host, args ?? {});
  } catch (error) {
    const message = error instanceof ToolError ? error.message : `${(error as Error).message ?? error}`;
    if (!(error instanceof ToolError)) console.error('dust3d agent tool', name, error);
    return { content: [text(message)], isError: true };
  }
}

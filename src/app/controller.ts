// The app's behaviour, apart from what it looks like: generation (one request in
// flight, edits meanwhile batched into the next), texturing and rigging, animation
// previews, opening and saving, the reference image, and the keyboard.

import { watch } from 'vue';
import { DirtyTracker } from '../document/dirty.ts';
import { type ChangeKind, EditorDocument } from '../document/document.ts';
import { isTrue, serializeSnapshotXml } from '../document/snapshot.ts';
import { SceneEditor } from '../editor/scene-edit.ts';
import { type EditMode, SkeletonView, isTyping } from '../editor/skeleton-view.ts';
import type { GenerateResult } from '../engine/client.ts';
import type { MeshBuffers } from '../engine/protocol.ts';
import { referenceImageBytes } from '../files.ts';
import type { AgentLink } from '../agent/link.ts';
import { rigTemplates } from '../rig-templates.ts';
import { toThreeClip, Viewer } from '../viewer.ts';
import { app, docRef, selectedEdgeIds, setStatus, state } from './store.ts';

const engine = app.engine;
const thumbnails = app.thumbnails;
const tracker = new DirtyTracker();
let unsubscribe = () => {};

let inFlight = false;
let pending = false;
let resetNext = false;
let frameNext: 'once' | 'follow' | undefined;
let busyTimer = 0;
// Texturing follows the mesh once edits pause (a drag would otherwise queue one per
// frame); its result is shown only if no newer mesh has arrived since.
const TEXTURE_DELAY_MS = 250;
let latestMeshId = 0;
let textureTimer = 0;
// The generation whose textured (and rigged) result is showing, if any.
let texturedId = 0;
let animationJob = 0;
/** A generated mesh not shown yet, because a clip is playing (see onResult). */
let heldMesh: MeshBuffers | undefined;

const doc = () => docRef.value;
export const rigType = () => doc().snapshot.canvas.rigType || 'None';

/** Texture jobs also rig: needed for the texture, or for a rig type. */
function wantsTextureJob() {
  return state.texture || rigType() !== 'None';
}

function scheduleTexture() {
  clearTimeout(textureTimer);
  if (!wantsTextureJob() || !latestMeshId || inFlight || pending || texturedId === latestMeshId) return;
  const id = latestMeshId;
  textureTimer = window.setTimeout(() => {
    if (id === latestMeshId && !inFlight && !pending && wantsTextureJob()) engine.texture(id);
  }, TEXTURE_DELAY_MS);
}

function showHeldMesh() {
  if (!heldMesh) return;
  app.viewer?.setMesh(heldMesh);
  heldMesh = undefined;
}

/** Preview an animation (undefined: the rest pose). */
export function preview(animationId: string | undefined) {
  if (animationId && !doc().snapshot.animations.has(animationId)) animationId = undefined;
  state.previewing = animationId;
  void updatePreview();
}

/** Play the previewed animation on the current rig (or show the rest pose). */
async function updatePreview() {
  const viewer = app.viewer!;
  const animation = state.previewing ? doc().snapshot.animations.get(state.previewing) : undefined;
  if (!animation) showHeldMesh();
  const job = ++animationJob;
  const rig = viewer.rig;
  if (!animation || !rig) {
    viewer.playAnimation(undefined);
    if (animation && rigType() !== 'None') setStatus('Rigging…');
    return;
  }
  const forId = texturedId;
  const { id: _id, name, type, ...params } = animation;
  const result = await engine.animate(forId, type, params);
  if (job !== animationJob || forId !== texturedId) return; // superseded
  if (result.status === 1 && result.clip) {
    viewer.playAnimation(toThreeClip(name, rig, result.clip));
    setStatus(`Playing ${name} (${result.engineMs.toFixed(0)} ms to generate)`);
  } else if (result.status === 0) {
    viewer.playAnimation(undefined);
    setStatus(`Animation ${name}: ${result.log || 'failed'}`, true);
  }
}

function requestGenerate() {
  if (inFlight) {
    pending = true;
    return;
  }
  pending = false;
  if (!doc().snapshot.nodes.size) {
    latestMeshId = 0;
    texturedId = 0;
    app.viewer?.setMesh(emptyMesh());
    state.stats.triangles = '0';
    setStatus('Empty document');
    lastResult = { status: 1, log: '', mesh: emptyMesh() };
    settled();
    return;
  }
  inFlight = true;
  const reset = resetNext;
  resetNext = false;
  if (reset) tracker.reset();
  const { xml, rootDirty } = tracker.engineInput(doc().snapshot);
  engine.generate(xml, { rootDirty, resetCache: reset });
  // most results arrive in well under a second; say so when one doesn't (wraps take long)
  const started = performance.now();
  clearInterval(busyTimer);
  busyTimer = window.setInterval(() => {
    const seconds = (performance.now() - started) / 1000;
    if (seconds > 0.3) setStatus(`Generating… ${seconds.toFixed(0)} s`);
  }, 250);
}

engine.onResult = (result: GenerateResult) => {
  const viewer = app.viewer!;
  inFlight = false;
  clearInterval(busyTimer);
  latestMeshId = result.id;
  texturedId = 0;
  thumbnails.update(result.previews);
  // While a clip plays, keep it playing until the new mesh is rigged and its clip made
  // (onTexture, then updatePreview), so the preview runs on while you edit.
  if (viewer.animating && state.previewing && !frameNext) {
    heldMesh = result.mesh;
  } else {
    heldMesh = undefined;
    viewer.setMesh(result.mesh, { frame: frameNext });
  }
  frameNext = undefined;
  state.stats.triangles = (result.mesh.positions.length / 9).toLocaleString();
  state.stats.engine = `${result.engineMs.toFixed(1)} ms`;
  state.stats.roundTrip = `${result.roundTripMs.toFixed(1)} ms`;
  const status = ['Generation failed', 'Up to date', 'Some parts failed to build'][result.status];
  setStatus(result.log ? `${status}: ${result.log}` : status, result.status !== 1);
  if (result.status === 0) resetNext = true; // the engine dropped its cache
  lastResult = { status: result.status, log: result.log, mesh: result.mesh };
  if (pending) requestGenerate();
  else {
    scheduleTexture();
    settled();
  }
};

engine.onTexture = (result) => {
  if (result.id !== latestMeshId || inFlight) return; // superseded
  heldMesh = undefined;
  if (result.status === 1 && result.mesh) {
    texturedId = result.id;
    app.viewer!.setTexturedMesh(result.mesh);
    // (none when the rig type is None, or no bones are assigned yet)
    app.rigged = app.viewer!.riggedMesh;
    state.riggedRev++;
    state.stats.texture = `${result.engineMs.toFixed(0)} ms`;
    for (const resolve of riggedWaiters.splice(0)) resolve();
    if (result.mesh.rigError) setStatus(`Rig: ${result.mesh.rigError}`, true);
    else if (rigType() !== 'None' && !result.mesh.rig) setStatus('Rig: assign bones to edges to rig the model', true);
    void updatePreview();
  } else if (result.status === 0) {
    for (const resolve of riggedWaiters.splice(0)) resolve();
    showHeldMesh();
    state.stats.texture = 'failed';
    console.warn('dust3d: texturing failed', result.log);
  }
};
engine.onError = (message) => setStatus(message, true);
thumbnails.onChange = () => state.thumbRev++;

function emptyMesh() {
  const none = new Float32Array(0);
  return { positions: none, normals: none, colors: none, edges: none };
}

// ---------------------------------------------------------------------------------
// For the agent link (src/agent): waiting for results, and the document without dialogs

let lastResult: { status: 0 | 1 | 2; log: string; mesh: MeshBuffers } | undefined;
let settleWaiters: (() => void)[] = [];
const riggedWaiters: (() => void)[] = [];

function settled() {
  for (const resolve of settleWaiters.splice(0)) resolve();
}

export const agentHost = {
  doc,
  rigType,
  /** The generation of the document as it is now (after any edits queued before the call). */
  async mesh(): Promise<{ status: 0 | 1 | 2; log: string; mesh: MeshBuffers }> {
    // let the change listeners queue their generation first
    await Promise.resolve();
    if (inFlight || pending || !lastResult) {
      const wait = new Promise<void>((resolve) => settleWaiters.push(resolve));
      if (!inFlight && !pending) requestGenerate(); // nothing generated yet (a new, empty document)
      let timer = 0;
      const timeout = new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('the generation did not finish within 5 minutes')), 300_000);
      });
      try {
        await Promise.race([wait, timeout]);
      } finally {
        clearTimeout(timer);
      }
    }
    return lastResult!;
  },
  /** The rigged mesh of the current generation, if the document rigs (waits for texturing, up to timeoutMs). */
  async rigged(timeoutMs = 20000): Promise<{ positions: Float32Array; rig: import('../engine/protocol.ts').RigData; colors?: Float32Array } | undefined> {
    await agentHost.mesh();
    if (rigType() === 'None') return undefined;
    if (texturedId !== latestMeshId) {
      if (!state.texture) scheduleTexture();
      await Promise.race([new Promise<void>((resolve) => riggedWaiters.push(resolve)), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
    }
    return app.viewer?.riggedMesh;
  },
  /** Generates an animation clip on the current rig. */
  async clip(animationId: string) {
    const animation = doc().snapshot.animations.get(animationId);
    if (!animation) throw new Error(`no animation ${animationId}`);
    const rigged = await agentHost.rigged();
    if (!rigged) throw new Error('the model is not rigged (no rig type, or no bones assigned)');
    const { id: _id, name: _name, type, ...params } = animation;
    const result = await engine.animate(texturedId, type, params);
    if (result.status !== 1 || !result.clip) throw new Error(`animation failed: ${result.log || 'the model changed'}`);
    return { clip: result.clip, rig: rigged.rig, positions: rigged.positions };
  },
  /** Replaces the open document, unsaved changes or not (the caller asks first). */
  replaceDocument(next: EditorDocument) {
    state.example = '';
    setDocument(next);
  },
  /** The model as .glb bytes (rigged, with every animation, or only animationId's). */
  async glb(animationId?: string): Promise<Uint8Array> {
    await agentHost.mesh();
    const viewer = app.viewer!;
    if (!viewer.triangleCount) throw new Error('nothing to export: the mesh is empty');
    const clips = [];
    const only = animationId ? doc().snapshot.animations.get(animationId) : undefined;
    if (animationId && !only) throw new Error(`no animation ${animationId}`);
    const rigged = await agentHost.rigged();
    if (rigged) {
      for (const animation of only ? [only] : doc().snapshot.animations.values()) {
        const { id: _id, name, type, ...params } = animation;
        const result = await engine.animate(texturedId, type, params);
        if (result.status === 1 && result.clip) clips.push(toThreeClip(name, rigged.rig, result.clip));
        else throw new Error(`animation ${name} failed: ${result.log || 'the model changed'}`);
      }
    }
    return new Uint8Array(await viewer.exportGlb(baseName(), clips));
  },
  /** Marks the document saved (its .ds3 was written by the agent). */
  markSaved() {
    state.rev++;
    updateChrome();
  },
};

let agentLink: AgentLink | undefined;

/** Turns the agent link on or off (remembered). */
export async function setAgentLink(on: boolean) {
  if (!agentLink) {
    if (!on) return;
    state.agent = 'searching';
    const { AgentLink } = await import('../agent/link.ts'); // only for those who use it
    agentLink ??= new AgentLink({
      ...agentHost,
      probe: (xml) => engine.probe(xml),
      animationTypes: () => state.animationTypes,
    });
    agentLink.onStatus = (status, detail) => {
      state.agent = status;
      state.agentDetail = detail;
    };
    agentLink.onActivity = (tool) => {
      state.agentActivity = tool ?? '';
      if (tool) setStatus(`Agent: ${tool.replace(/_/g, ' ')}…`);
    };
  }
  // a hot-replaced controller must not leave its link connected (development)
  import.meta.hot?.dispose(() => agentLink?.stop());
  localStorage.setItem('dust3d.agent', on ? '1' : '0');
  if (on) agentLink.start();
  else agentLink.stop();
}

// ---------------------------------------------------------------------------------
// Document lifecycle

function setDocument(next: EditorDocument) {
  unsubscribe();
  docRef.value = next;
  unsubscribe = next.onChange(onDocumentChange);
  app.skeleton!.setDocument(next);
  thumbnails.clear(); // the engine's cache is reset too, so all come again
  app.scene!.setDocument(next);
  app.rigged = undefined;
  state.activeGroup = undefined;
  state.selectedBone = undefined;
  state.riggedRev++;
  preview(undefined);
  void showReference();
  lastMeshKey = meshKey();
  resetNext = true;
  frameNext = next.snapshot.nodes.size ? 'once' : 'follow';
  engine.setAssets(next.assets);
  updateChrome();
  requestGenerate();
}

// Edits that touch only animations leave the mesh (and rig) as they are.
let lastMeshKey = '';
function meshKey() {
  return serializeSnapshotXml({ ...doc().snapshot, animations: new Map() });
}

function onDocumentChange(kind: ChangeKind) {
  state.rev++;
  if (kind === 'state') return updateChrome();
  // (the edit that uses it follows, and its generation waits for these)
  if (kind === 'assets') return engine.setAssets(doc().assets);
  if (kind === 'reference') {
    updateChrome();
    return void showReference();
  }
  app.skeleton!.documentChanged();
  app.scene!.update();
  if (state.previewing && !doc().snapshot.animations.has(state.previewing)) preview(undefined);
  updateChrome();
  const key = meshKey();
  if (key === lastMeshKey) return void updatePreview();
  lastMeshKey = key;
  requestGenerate();
}

function updateChrome() {
  const d = doc();
  document.title = `${d.modified ? '• ' : ''}${d.name} — Dust3D Web`;
}

function confirmDiscard(): boolean {
  const d = doc();
  return !d.modified || confirm(`Discard unsaved changes to ${d.name}?`);
}

export async function openExample(path: string) {
  if (!path || !confirmDiscard()) return;
  state.example = path;
  setStatus(`Loading ${path}…`);
  const response = await fetch(`${import.meta.env.BASE_URL}models/${path}`);
  if (!response.ok) return setStatus(`${path}: HTTP ${response.status}`, true);
  openBytes(new Uint8Array(await response.arrayBuffer()), path.split('/').pop()!);
}

export async function openFile(file: File) {
  if (!confirmDiscard()) return;
  state.example = '';
  openBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}

function openBytes(bytes: Uint8Array, name: string) {
  try {
    setDocument(EditorDocument.fromDs3(bytes, name));
    setStatus(`Generating ${name}…`);
  } catch (error) {
    setStatus(`${name}: ${(error as Error).message}`, true);
  }
}

export function newDocument() {
  if (!confirmDiscard()) return;
  state.example = '';
  setDocument(new EditorDocument());
  setMode('add');
}

function download(data: BlobPart, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function baseName() {
  return doc().name.replace(/\.ds3$/i, '') || 'untitled';
}

export function save() {
  download(doc().toDs3() as Uint8Array<ArrayBuffer>, `${baseName()}.ds3`);
  state.rev++; // saved: no longer modified
  updateChrome();
}

/** Asks for a .ds3 file and opens it. */
export function chooseFile() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.ds3';
  input.onchange = () => input.files?.[0] && void openFile(input.files[0]);
  input.click();
}

// ---------------------------------------------------------------------------------
// Reference (turnaround) image

let referenceRequest = 0;
async function showReference() {
  const request = ++referenceRequest;
  const bytes = doc().referenceImage;
  const image = bytes ? await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>])).catch(() => undefined) : undefined;
  if (request !== referenceRequest) return; // a newer document or image
  app.skeleton!.setReference(image);
  state.hasReference = !!image;
  if (image && !doc().snapshot.nodes.size) app.skeleton!.fit();
}

let referenceEdit = 0;
export async function setReferenceFrom(file: File) {
  const target = doc();
  const edit = ++referenceEdit;
  try {
    const image = await referenceImageBytes(file);
    // dropped when the document was switched or the reference set again meanwhile
    if (target === doc() && edit === referenceEdit) target.setReferenceImage(image);
  } catch {
    setStatus(`${file.name}: not an image this browser can read`, true);
  }
}

export function removeReference() {
  referenceEdit++;
  doc().setReferenceImage(undefined);
}

// ---------------------------------------------------------------------------------
// Export

/** The model as .glb; rigged, with its skin and every animation, or only `animationId`'s. */
export async function exportGlb(animationId?: string) {
  const viewer = app.viewer!;
  if (!viewer.triangleCount) return setStatus('Nothing to export yet', true);
  // Rigged: with the skin and every animation (as the desktop's glTF export).
  const rig = viewer.rig;
  const clips = [];
  const only = animationId ? doc().snapshot.animations.get(animationId) : undefined;
  if (animationId && !rig) return setStatus('Export: the model is not rigged yet', true);
  if (rig) {
    const forId = texturedId;
    for (const animation of only ? [only] : doc().snapshot.animations.values()) {
      const { id: _id, name, type, ...params } = animation;
      const result = await engine.animate(forId, type, params);
      if (result.status === 1 && result.clip) clips.push(toThreeClip(name, rig, result.clip));
      else return setStatus(`Export: animation ${name} failed (${result.log || 'the model changed'})`, true);
    }
  } else if (rigType() !== 'None' && wantsTextureJob()) {
    setStatus('Exporting without the rig: it is not ready yet', true);
  }
  const file = only ? `${baseName()}-${(only.name || only.type).replace(/[^\w.-]+/g, '_')}` : baseName();
  download(await viewer.exportGlb(baseName(), clips), `${file}.glb`);
}

// ---------------------------------------------------------------------------------
// Editing commands

export function setMode(mode: EditMode) {
  app.skeleton?.setMode(mode);
}

function togglePartFlag(key: string) {
  const d = doc();
  const ids = app.skeleton!.selectedPartIds();
  if (!ids.length) return;
  const allOn = ids.every((id) => isTrue(d.part(id)?.[key]));
  d.edit(() => d.setPartAttributes(ids, { [key]: allOn ? 'false' : 'true' }));
}

function toggleVisible() {
  const d = doc();
  const ids = app.skeleton!.selectedPartIds();
  if (!ids.length) return;
  const anyVisible = ids.some((id) => d.isPartVisible(id));
  d.edit(() => d.setPartAttributes(ids, { visible: anyVisible ? 'false' : 'true' }));
}

export function toggleLock(lock: keyof typeof state.locks) {
  state.locks[lock] = !state.locks[lock];
  const on = (['x', 'y', 'z', 'radius'] as const).filter((name) => state.locks[name]).map((name) => (name === 'radius' ? 'radius' : name.toUpperCase()));
  setStatus(on.length ? `Locked: ${on.join(', ')}` : 'Locks off');
}

/** Assigns the selected edges to the bone picked in the Rig tab; false if it could not. */
export function assignSelectedEdges(): boolean {
  const d = doc();
  const edges = selectedEdgeIds();
  if (!state.selectedBone || !edges.length || !rigTemplates.has(rigType())) return false;
  const bone = state.selectedBone;
  d.edit(() => d.setEdgeAttributes(edges, { boneName: bone }));
  return true;
}

function onKeyDown(e: KeyboardEvent) {
  state.orbit = e.altKey;
  if (isTyping(e) || state.helpOpen || state.agentOpen) return;
  const d = doc();
  const skeleton = app.skeleton!;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const handled = () => e.preventDefault();
  if (mod) {
    if (key === 'z' && !e.shiftKey) return handled(), d.undo();
    if ((key === 'z' && e.shiftKey) || key === 'y') return handled(), d.redo();
    if (key === 's') return handled(), save();
    if (key === 'o') return handled(), chooseFile();
    if (key === 'a') return handled(), skeleton.selectAll();
    return;
  }
  if (e.altKey) return;
  const step = e.shiftKey ? 10 : 1;
  switch (e.key) {
    case 'Delete':
    case 'Backspace':
      return handled(), skeleton.deleteSelection();
    case 'Escape':
      if (skeleton.mode === 'add') setMode('select');
      else skeleton.select([]);
      return handled();
    case 'ArrowLeft':
      return handled(), skeleton.nudgeSelection(-step, 0);
    case 'ArrowRight':
      return handled(), skeleton.nudgeSelection(step, 0);
    case 'ArrowUp':
      return handled(), skeleton.nudgeSelection(0, -step);
    case 'ArrowDown':
      return handled(), skeleton.nudgeSelection(0, step);
    case '[':
      return handled(), skeleton.scaleSelectionRadius(1 / 1.1);
    case ']':
      return handled(), skeleton.scaleSelectionRadius(1.1);
    case '?':
      return handled(), (state.helpOpen = true);
    case 'Enter':
      if (state.sideTab === 'Rig' && assignSelectedEdges()) handled();
      return;
  }
  switch (key) {
    case 'x':
    case 'y':
    case 'z':
      return handled(), toggleLock(key);
    case 'a': return handled(), setMode('add');
    case 's': return handled(), setMode('select');
    case 'f': return handled(), skeleton.fit();
    case 'w': return handled(), (state.wireframe = !state.wireframe);
    case 't': return handled(), (state.texture = !state.texture);
    case 'm': return handled(), togglePartFlag('xMirrored');
    case 'b': return handled(), togglePartFlag('subdived');
    case 'u': return handled(), togglePartFlag('rounded');
    case 'c': return handled(), togglePartFlag('chamfered');
    case 'j': return handled(), togglePartFlag('disabled');
    case 'l': return handled(), togglePartFlag('locked');
    case 'h': return handled(), toggleVisible();
  }
}

// ---------------------------------------------------------------------------------
// Start: the editors take their panes, then the engine and the first document load.

export async function start(panes: { skeleton: HTMLElement; viewport: HTMLElement }) {
  const viewer = (app.viewer = new Viewer(panes.viewport));
  const skeleton = (app.skeleton = new SkeletonView(panes.skeleton, doc()));
  const scene = (app.scene = new SceneEditor(viewer, doc(), {
    selectedNodeIds: () => skeleton.selectionNodeIds(),
    selectNodes: (ids, additive) => skeleton.select(ids, [], additive),
  }));
  skeleton.onModeChange = (mode) => (state.mode = mode);
  skeleton.onSelectionChange = () => {
    state.selRev++;
    scene.update();
  };

  // view settings
  watch(() => state.wireframe, (on) => (viewer.wireframe = on), { immediate: true });
  watch(
    () => state.wireframeWidth,
    (px) => {
      viewer.wireframeWidth = px;
      localStorage.setItem('dust3d.wireframeWidth', String(px));
    },
    { immediate: true },
  );
  watch(() => state.texture, (on) => {
    viewer.texture = on;
    scheduleTexture();
  });
  watch(() => state.bones, (on) => (viewer.bones = on));
  watch(() => state.referenceOpacity, (alpha) => (skeleton.referenceAlpha = alpha));
  watch(() => state.overlay, (on) => localStorage.setItem('dust3d.layout', on ? 'overlay' : 'split'));
  watch(() => state.sideTab, (tab) => localStorage.setItem('dust3d.sideTab', tab));
  watch(() => state.partsView, (view) => localStorage.setItem('dust3d.partsView', view));

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', (e) => (state.orbit = e.altKey));
  window.addEventListener('blur', () => (state.orbit = false));
  // Unsaved changes: ask before leaving. Not in development, where it would block reloads
  // (yours and Vite's after a code change).
  if (!import.meta.env.DEV) {
    window.addEventListener('beforeunload', (e) => {
      if (doc().modified) e.preventDefault();
    });
  }
  // Drag and drop a .ds3 anywhere.
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    dragDepth++;
    state.dropHint = true;
  });
  window.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) state.dropHint = false;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    state.dropHint = false;
    const file = e.dataTransfer?.files[0];
    if (file) void openFile(file);
  });

  // For poking at the app from the console in development.
  if (import.meta.env.DEV) {
    Object.assign(window, { dust3d: { get doc() { return doc(); }, viewer, skeleton, engine, scene, thumbnails, state, preview, assignSelectedEdges } });
  }

  unsubscribe = doc().onChange(onDocumentChange);
  updateChrome();
  const { threads, animationTypes } = await engine.ready.catch((error: Error) => {
    setStatus(error.message, true);
    throw error;
  });
  state.animationTypes = animationTypes;
  state.stats.threads = String(threads);

  const paths: string[] = await fetch(`${import.meta.env.BASE_URL}models/index.json`)
    .then((r) => (r.ok ? r.json() : []))
    .catch(() => []);
  state.examples = paths;

  const params = new URLSearchParams(location.search);
  if (params.has('agent') || localStorage.getItem('dust3d.agent') === '1') void setAgentLink(true);

  const initial = params.get('model') ?? (params.has('agent') ? undefined : paths.find((p) => p.includes('camel')));
  if (initial) await openExample(initial);
  else {
    setStatus('Ready');
    setMode('add');
  }
}

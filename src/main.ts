import { DirtyTracker } from './document/dirty.ts';
import { type ChangeKind, EditorDocument } from './document/document.ts';
import { isTrue, serializeSnapshotXml } from './document/snapshot.ts';
import { PartsPanel } from './editor/parts-panel.ts';
import { RigPanel } from './editor/rig-panel.ts';
import { type EditMode, SkeletonView, isTyping } from './editor/skeleton-view.ts';
import { EngineClient, type GenerateResult } from './engine/client.ts';
import { toThreeClip, Viewer } from './viewer.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const ui = {
  newButton: $<HTMLButtonElement>('new-button'),
  open: $<HTMLButtonElement>('open-button'),
  save: $<HTMLButtonElement>('save-button'),
  exportGlb: $<HTMLButtonElement>('export-button'),
  file: $<HTMLInputElement>('file-input'),
  modeSelect: $<HTMLButtonElement>('mode-select'),
  modeAdd: $<HTMLButtonElement>('mode-add'),
  undo: $<HTMLButtonElement>('undo-button'),
  redo: $<HTMLButtonElement>('redo-button'),
  select: $<HTMLSelectElement>('model-select'),
  title: $<HTMLElement>('doc-title'),
  help: $<HTMLButtonElement>('help-button'),
  helpDialog: $<HTMLDialogElement>('help-dialog'),
  skeleton: $<HTMLElement>('skeleton-pane'),
  viewport: $<HTMLElement>('viewport'),
  parts: $<HTMLElement>('parts-pane'),
  wireframe: $<HTMLInputElement>('wireframe-toggle'),
  texture: $<HTMLInputElement>('texture-toggle'),
  bones: $<HTMLInputElement>('bones-toggle'),
  referenceButton: $<HTMLButtonElement>('reference-button'),
  referenceInput: $<HTMLInputElement>('reference-input'),
  referenceOpacity: $<HTMLInputElement>('reference-opacity'),
  referenceRemove: $<HTMLButtonElement>('reference-remove'),
  textureMs: $<HTMLElement>('stat-texture'),
  dropHint: $<HTMLElement>('drop-hint'),
  status: $<HTMLElement>('status'),
  triangles: $<HTMLElement>('stat-triangles'),
  engineMs: $<HTMLElement>('stat-engine'),
  roundTrip: $<HTMLElement>('stat-roundtrip'),
  threads: $<HTMLElement>('stat-threads'),
};

let doc = new EditorDocument();
let unsubscribe = () => {};
const viewer = new Viewer(ui.viewport);
const engine = new EngineClient();
const skeleton = new SkeletonView(ui.skeleton, doc);
const parts = new PartsPanel(ui.parts, doc, {
  selectedPartIds: () => skeleton.selectedPartIds(),
  selectParts: (partIds, additive) => {
    const parts = new Set(partIds);
    const ids = [...doc.snapshot.nodes.values()].filter((n) => parts.has(n.partId)).map((n) => n.id);
    skeleton.select(ids, [], additive);
  },
});
const rigContainer = document.createElement('section');
rigContainer.className = 'rig-panel';
ui.parts.append(rigContainer);
const rigPanel = new RigPanel(rigContainer, doc, {
  selectedEdges: () => skeleton.selectedEdges,
  onPreview: () => void updatePreview(),
});

// ---------------------------------------------------------------------------------
// Generation: one request in flight; edits made meanwhile are batched into the next.
// The dirty tracker diffs against what the engine last generated, so nothing is lost.

const tracker = new DirtyTracker();
let inFlight = false;
let pending = false;
let resetNext = false;
let frameNext: 'once' | 'follow' | undefined;
let lastStatus = '';
// Texturing follows the mesh once edits pause (a drag would otherwise queue one per
// frame); its result is shown only if no newer mesh has arrived since.
const TEXTURE_DELAY_MS = 250;
let latestMeshId = 0;
let textureTimer = 0;

// The generation whose textured (and rigged) result is showing, if any.
let texturedId = 0;
let animationJob = 0;

/** Texture jobs also rig: needed for the texture, or for a rig type. */
function wantsTextureJob() {
  return ui.texture.checked || rigPanel.rigType !== 'None';
}

function scheduleTexture() {
  clearTimeout(textureTimer);
  if (!wantsTextureJob() || !latestMeshId || inFlight || pending || texturedId === latestMeshId) return;
  const id = latestMeshId;
  textureTimer = window.setTimeout(() => {
    if (id === latestMeshId && !inFlight && !pending && wantsTextureJob()) engine.texture(id);
  }, TEXTURE_DELAY_MS);
}

/** Play the animation the rig panel previews on the current rig (or show the rest pose). */
async function updatePreview() {
  const animation = rigPanel.previewing ? doc.snapshot.animations.get(rigPanel.previewing) : undefined;
  const job = ++animationJob;
  const rig = viewer.rig;
  if (!animation || !rig) {
    viewer.playAnimation(undefined);
    if (animation && rigPanel.rigType !== 'None') setStatus('Rigging…');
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
  if (!doc.snapshot.nodes.size) {
    latestMeshId = 0;
    texturedId = 0;
    viewer.setMesh(emptyMesh());
    ui.triangles.textContent = '0';
    setStatus('Empty document');
    return;
  }
  inFlight = true;
  const reset = resetNext;
  resetNext = false;
  if (reset) tracker.reset();
  const { xml, rootDirty } = tracker.engineInput(doc.snapshot);
  engine.generate(xml, { rootDirty, resetCache: reset });
}

engine.onResult = (result: GenerateResult) => {
  inFlight = false;
  latestMeshId = result.id;
  texturedId = 0;
  viewer.setMesh(result.mesh, { frame: frameNext });
  frameNext = undefined;
  ui.triangles.textContent = (result.mesh.positions.length / 9).toLocaleString();
  ui.engineMs.textContent = `${result.engineMs.toFixed(1)} ms`;
  ui.roundTrip.textContent = `${result.roundTripMs.toFixed(1)} ms`;
  lastStatus = ['Generation failed', 'Up to date', 'Some parts failed to build'][result.status];
  setStatus(result.log ? `${lastStatus}: ${result.log}` : lastStatus, result.status !== 1);
  if (result.status === 0) resetNext = true; // the engine dropped its cache
  if (pending) requestGenerate();
  else scheduleTexture();
};
engine.onTexture = (result) => {
  if (result.id !== latestMeshId || inFlight) return; // superseded
  if (result.status === 1 && result.mesh) {
    texturedId = result.id;
    viewer.setTexturedMesh(result.mesh);
    ui.textureMs.textContent = `${result.engineMs.toFixed(0)} ms`;
    if (result.mesh.rigError) setStatus(`Rig: ${result.mesh.rigError}`, true);
    else if (rigPanel.rigType !== 'None' && !result.mesh.rig) setStatus('Rig: assign bones to edges to rig the model', true);
    void updatePreview();
  } else if (result.status === 0) {
    ui.textureMs.textContent = 'failed';
    console.warn('dust3d: texturing failed', result.log);
  }
};
engine.onError = (message) => setStatus(message, true);

function emptyMesh() {
  const none = new Float32Array(0);
  return { positions: none, normals: none, colors: none, edges: none };
}

function setStatus(text: string, warn = false) {
  ui.status.textContent = text;
  ui.status.classList.toggle('warn', warn);
}

// ---------------------------------------------------------------------------------
// Document lifecycle

function setDocument(next: EditorDocument) {
  unsubscribe();
  doc = next;
  unsubscribe = doc.onChange(onDocumentChange);
  skeleton.setDocument(doc);
  parts.setDocument(doc);
  rigPanel.setDocument(doc);
  void showReference();
  lastMeshKey = meshKey();
  resetNext = true;
  frameNext = doc.snapshot.nodes.size ? 'once' : 'follow';
  engine.setAssets(doc.assets);
  updateChrome();
  requestGenerate();
}

// Edits that touch only animations leave the mesh (and rig) as they are.
let lastMeshKey = '';
function meshKey() {
  return serializeSnapshotXml({ ...doc.snapshot, animations: new Map() });
}

function onDocumentChange(kind: ChangeKind) {
  if (kind === 'state') return updateChrome();
  if (kind === 'reference') {
    updateChrome();
    return void showReference();
  }
  skeleton.documentChanged();
  parts.render();
  rigPanel.documentChanged();
  updateChrome();
  const key = meshKey();
  if (key === lastMeshKey) return void updatePreview();
  lastMeshKey = key;
  requestGenerate();
}

function updateChrome() {
  ui.undo.disabled = !doc.canUndo;
  ui.redo.disabled = !doc.canRedo;
  ui.title.textContent = `${doc.name}${doc.modified ? ' •' : ''}`;
  document.title = `${doc.modified ? '• ' : ''}${doc.name} — Dust3D Web`;
}

function confirmDiscard(): boolean {
  return !doc.modified || confirm(`Discard unsaved changes to ${doc.name}?`);
}

async function openUrl(path: string) {
  if (!confirmDiscard()) return;
  setStatus(`Loading ${path}…`);
  const response = await fetch(`${import.meta.env.BASE_URL}models/${path}`);
  if (!response.ok) return setStatus(`${path}: HTTP ${response.status}`, true);
  openBytes(new Uint8Array(await response.arrayBuffer()), path.split('/').pop()!);
}

async function openFile(file: File) {
  if (!confirmDiscard()) return;
  ui.select.value = '';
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

function download(data: BlobPart, filename: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function baseName() {
  return doc.name.replace(/\.ds3$/i, '') || 'untitled';
}

function save() {
  download(doc.toDs3() as Uint8Array<ArrayBuffer>, `${baseName()}.ds3`);
  updateChrome();
}

// ---------------------------------------------------------------------------------
// Reference (turnaround) image

let referenceRequest = 0;
async function showReference() {
  const request = ++referenceRequest;
  const png = doc.referenceImage;
  const image = png ? await createImageBitmap(new Blob([png as Uint8Array<ArrayBuffer>])).catch(() => undefined) : undefined;
  if (request !== referenceRequest) return; // a newer document or image
  skeleton.setReference(image);
  ui.referenceRemove.hidden = ui.referenceOpacity.hidden = !image;
  if (image && !doc.snapshot.nodes.size) skeleton.fit();
}

/** Any image file, stored as PNG (the desktop's canvas.png). */
let referenceEdit = 0;
async function setReferenceFrom(file: File) {
  const target = doc;
  const edit = ++referenceEdit;
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = file.type === 'image/png' ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    // dropped when the document was switched or the reference set again meanwhile
    if (target === doc && edit === referenceEdit) doc.setReferenceImage(png);
  } catch {
    setStatus(`${file.name}: not an image this browser can read`, true);
  }
}

ui.referenceButton.onclick = () => ui.referenceInput.click();
ui.referenceInput.onchange = () => {
  const file = ui.referenceInput.files?.[0];
  ui.referenceInput.value = '';
  if (file) void setReferenceFrom(file);
};
ui.referenceRemove.onclick = () => {
  referenceEdit++;
  doc.setReferenceImage(undefined);
};
ui.referenceOpacity.oninput = () => (skeleton.referenceAlpha = Number(ui.referenceOpacity.value));

function textureToggled() {
  viewer.texture = ui.texture.checked;
  scheduleTexture();
}

async function exportGlb() {
  if (!viewer.triangleCount) return setStatus('Nothing to export yet', true);
  // Rigged: with the skin and every animation (as the desktop's glTF export).
  const rig = viewer.rig;
  const clips = [];
  if (rig) {
    const forId = texturedId;
    for (const animation of doc.snapshot.animations.values()) {
      const { id: _id, name, type, ...params } = animation;
      const result = await engine.animate(forId, type, params);
      if (result.status === 1 && result.clip) clips.push(toThreeClip(name, rig, result.clip));
      else return setStatus(`Export: animation ${name} failed (${result.log || 'the model changed'})`, true);
    }
  } else if (rigPanel.rigType !== 'None' && wantsTextureJob()) {
    setStatus('Exporting without the rig: it is not ready yet', true);
  }
  download(await viewer.exportGlb(baseName(), clips), `${baseName()}.glb`);
}

// ---------------------------------------------------------------------------------
// Selection-driven part toggles (desktop shortcuts)

function togglePartFlag(key: string) {
  const ids = skeleton.selectedPartIds();
  if (!ids.length) return;
  const allOn = ids.every((id) => isTrue(doc.part(id)?.[key]));
  doc.edit(() => doc.setPartAttributes(ids, { [key]: allOn ? 'false' : 'true' }));
}

function toggleVisible() {
  const ids = skeleton.selectedPartIds();
  if (!ids.length) return;
  const anyVisible = ids.some((id) => doc.isPartVisible(id));
  doc.edit(() => doc.setPartAttributes(ids, { visible: anyVisible ? 'false' : 'true' }));
}

function setMode(mode: EditMode) {
  skeleton.setMode(mode);
}

skeleton.onModeChange = (mode) => {
  ui.modeSelect.setAttribute('aria-checked', String(mode === 'select'));
  ui.modeAdd.setAttribute('aria-checked', String(mode === 'add'));
};
skeleton.onSelectionChange = () => {
  parts.render();
  rigPanel.render();
};
ui.bones.onchange = () => (viewer.bones = ui.bones.checked);
// For poking at the app from the console in development.
if (import.meta.env.DEV) Object.assign(window, { dust3d: { get doc() { return doc; }, viewer, skeleton, rigPanel, engine } });

// ---------------------------------------------------------------------------------
// Wiring

ui.newButton.onclick = () => {
  if (!confirmDiscard()) return;
  ui.select.value = '';
  setDocument(new EditorDocument());
  setMode('add');
};
ui.open.onclick = () => ui.file.click();
ui.file.onchange = () => {
  if (ui.file.files?.[0]) openFile(ui.file.files[0]);
  ui.file.value = '';
};
ui.save.onclick = save;
ui.exportGlb.onclick = exportGlb;
ui.modeSelect.onclick = () => setMode('select');
ui.modeAdd.onclick = () => setMode('add');
ui.undo.onclick = () => doc.undo();
ui.redo.onclick = () => doc.redo();
ui.wireframe.onchange = () => (viewer.wireframe = ui.wireframe.checked);
ui.texture.onchange = textureToggled;
ui.help.onclick = () => ui.helpDialog.showModal();
ui.select.onchange = () => ui.select.value && openUrl(ui.select.value);

window.addEventListener('beforeunload', (e) => {
  if (doc.modified) e.preventDefault();
});

window.addEventListener('keydown', (e) => {
  if (isTyping(e) || ui.helpDialog.open) return;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const handled = () => e.preventDefault();
  if (mod) {
    if (key === 'z' && !e.shiftKey) return handled(), doc.undo();
    if ((key === 'z' && e.shiftKey) || key === 'y') return handled(), doc.redo();
    if (key === 's') return handled(), save();
    if (key === 'o') return handled(), ui.file.click();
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
      return handled(), ui.helpDialog.showModal();
  }
  switch (key) {
    case 'a': return handled(), setMode('add');
    case 's': return handled(), setMode('select');
    case 'f': return handled(), skeleton.fit();
    case 'w':
      ui.wireframe.checked = !ui.wireframe.checked;
      viewer.wireframe = ui.wireframe.checked;
      return handled();
    case 't':
      ui.texture.checked = !ui.texture.checked;
      return handled(), textureToggled();
    case 'm': return handled(), togglePartFlag('xMirrored');
    case 'b': return handled(), togglePartFlag('subdived');
    case 'u': return handled(), togglePartFlag('rounded');
    case 'c': return handled(), togglePartFlag('chamfered');
    case 'j': return handled(), togglePartFlag('disabled');
    case 'l': return handled(), togglePartFlag('locked');
    case 'h': return handled(), toggleVisible();
  }
});

// Drag and drop a .ds3 anywhere.
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  ui.dropHint.hidden = false;
});
window.addEventListener('dragleave', () => {
  if (--dragDepth <= 0) ui.dropHint.hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  ui.dropHint.hidden = true;
  const file = e.dataTransfer?.files[0];
  if (file) openFile(file);
});

async function init() {
  unsubscribe = doc.onChange(onDocumentChange);
  updateChrome();
  parts.render();
  const { threads, animationTypes } = await engine.ready.catch((error: Error) => {
    setStatus(error.message, true);
    throw error;
  });
  rigPanel.setAnimationTypes(animationTypes);
  ui.threads.textContent = String(threads);

  const paths: string[] = await fetch(`${import.meta.env.BASE_URL}models/index.json`)
    .then((r) => (r.ok ? r.json() : []))
    .catch(() => []);
  ui.select.replaceChildren(new Option('—', ''), ...paths.map((p) => new Option(p.replace(/\.ds3$/, ''), p)));

  const initial = new URLSearchParams(location.search).get('model') ?? paths.find((p) => p.includes('camel'));
  if (initial) {
    ui.select.value = initial;
    await openUrl(initial);
  } else {
    setStatus('Ready');
    setMode('add');
  }
}

init();

import { DirtyTracker } from './document/dirty.ts';
import { EditorDocument } from './document/document.ts';
import { isTrue } from './document/snapshot.ts';
import { PartsPanel } from './editor/parts-panel.ts';
import { type EditMode, SkeletonView, isTyping } from './editor/skeleton-view.ts';
import { EngineClient, type GenerateResult } from './engine/client.ts';
import { Viewer } from './viewer.ts';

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
  selectPart: (partId, additive) => {
    const ids = [...doc.snapshot.nodes.values()].filter((n) => n.partId === partId).map((n) => n.id);
    skeleton.select(ids, [], additive);
  },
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

function scheduleTexture() {
  clearTimeout(textureTimer);
  if (!ui.texture.checked || !latestMeshId || inFlight || pending) return;
  const id = latestMeshId;
  textureTimer = window.setTimeout(() => {
    if (id === latestMeshId && !inFlight && !pending && ui.texture.checked) engine.texture(id);
  }, TEXTURE_DELAY_MS);
}

function requestGenerate() {
  if (inFlight) {
    pending = true;
    return;
  }
  pending = false;
  if (!doc.snapshot.nodes.size) {
    latestMeshId = 0;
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
  if (result.id !== latestMeshId || !ui.texture.checked || inFlight) return; // superseded
  if (result.status === 1 && result.mesh) {
    viewer.setTexturedMesh(result.mesh);
    ui.textureMs.textContent = `${result.engineMs.toFixed(0)} ms`;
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
  resetNext = true;
  frameNext = doc.snapshot.nodes.size ? 'once' : 'follow';
  engine.setAssets(doc.assets);
  updateChrome();
  requestGenerate();
}

function onDocumentChange(kind: 'content' | 'state') {
  if (kind === 'state') return updateChrome();
  skeleton.documentChanged();
  parts.render();
  updateChrome();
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

function textureToggled() {
  ui.textureMs.textContent = '–';
  if (ui.texture.checked) return scheduleTexture();
  clearTimeout(textureTimer);
  // Back to the vertex-coloured mesh: regenerate from the cache (cheap).
  pending = false;
  if (!inFlight) requestGenerate();
}

async function exportGlb() {
  if (!viewer.triangleCount) return setStatus('Nothing to export yet', true);
  download(await viewer.exportGlb(baseName()), `${baseName()}.glb`);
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
skeleton.onSelectionChange = () => parts.render();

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
  const { threads } = await engine.ready.catch((error: Error) => {
    setStatus(error.message, true);
    throw error;
  });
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

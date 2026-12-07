import { DirtyTracker } from './document/dirty.ts';
import { type ChangeKind, EditorDocument, editLocks } from './document/document.ts';
import { referenceImageBytes } from './files.ts';
import { splitter } from './splitter.ts';
import { isTrue, serializeSnapshotXml } from './document/snapshot.ts';
import { PartsPanel } from './editor/parts-panel.ts';
import { Thumbnails } from './editor/thumbnails.ts';
import { SceneEditor } from './editor/scene-edit.ts';
import { RigPanel } from './editor/rig-panel.ts';
import { type EditMode, SkeletonView, isTyping } from './editor/skeleton-view.ts';
import { EngineClient, type GenerateResult } from './engine/client.ts';
import type { MeshBuffers } from './engine/protocol.ts';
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
  workspace: $<HTMLElement>('workspace'),
  lockX: $<HTMLButtonElement>('lock-x'),
  lockY: $<HTMLButtonElement>('lock-y'),
  lockZ: $<HTMLButtonElement>('lock-z'),
  lockRadius: $<HTMLButtonElement>('lock-radius'),
  layoutToggle: $<HTMLButtonElement>('layout-toggle'),
  splitSkeleton: $<HTMLElement>('split-skeleton'),
  splitParts: $<HTMLElement>('split-parts'),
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
  wireframeWidth: $<HTMLInputElement>('wireframe-width'),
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
const scene = new SceneEditor(viewer, doc, {
  selectedNodeIds: () => skeleton.selectionNodeIds(),
  selectNodes: (ids, additive) => skeleton.select(ids, [], additive),
});

// The right column: Parts (the component tree, the selection's properties below it) and
// Rig (bones and animations, which concern the whole model) as tabs.
const tabBar = document.createElement('div');
tabBar.className = 'side-tabs top-tabs';
tabBar.setAttribute('role', 'tablist');
const partsPage = document.createElement('section');
partsPage.className = 'side-page parts-page';
const treeContainer = document.createElement('div');
treeContainer.className = 'tree-container';
const treeSplitter = document.createElement('div');
treeSplitter.className = 'splitter splitter-y';
treeSplitter.setAttribute('role', 'separator');
treeSplitter.title = 'Drag to resize; double-click to reset';
const optionsContainer = document.createElement('section');
optionsContainer.className = 'side-panel';
optionsContainer.setAttribute('aria-label', 'Properties');
partsPage.append(treeContainer, treeSplitter, optionsContainer);
const rigContainer = document.createElement('section');
rigContainer.className = 'side-page side-panel rig-panel';
ui.parts.append(tabBar, partsPage, rigContainer);
const tabs: [string, HTMLElement][] = [
  ['Parts', partsPage],
  ['Rig', rigContainer],
];
function showTab(name: string) {
  for (const [label, panel] of tabs) panel.hidden = label !== name;
  for (const b of tabBar.querySelectorAll<HTMLButtonElement>('button[role=tab]')) b.setAttribute('aria-selected', String(b.textContent === name));
  tabBar.classList.toggle('on-parts', name === 'Parts');
  localStorage.setItem('dust3d.sideTab', name);
}
for (const [label, panel] of tabs) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.setAttribute('role', 'tab');
  b.onclick = () => showTab(label);
  panel.setAttribute('role', 'tabpanel');
  tabBar.append(b);
}
showTab(localStorage.getItem('dust3d.sideTab') === 'Rig' ? 'Rig' : 'Parts');

const thumbnails = new Thumbnails();
const parts = new PartsPanel(treeContainer, optionsContainer, doc, {
  selectedPartIds: () => skeleton.selectedPartIds(),
  selectParts: (partIds, additive) => {
    const parts = new Set(partIds);
    const ids = [...doc.snapshot.nodes.values()].filter((n) => parts.has(n.partId)).map((n) => n.id);
    skeleton.select(ids, [], additive);
  },
  setStatus: (text, error) => setStatus(text, error),
}, thumbnails);
thumbnails.onChange = () => parts.refreshThumbnails();
tabBar.append(parts.viewSwitch); // list / grid, shown on the Parts tab
const rigPanel = new RigPanel(rigContainer, doc, {
  selectedEdges: () => skeleton.selectedEdges,
  onPreview: () => void updatePreview(),
  exportAnimation: (id) => void exportGlb(id),
  selectEdges: (ids) => skeleton.select([], ids),
  riggedMesh: () => viewer.riggedMesh,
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
/** A generated mesh not shown yet, because a clip is playing (see onResult). */
let heldMesh: MeshBuffers | undefined;
function showHeldMesh() {
  if (!heldMesh) return;
  viewer.setMesh(heldMesh);
  heldMesh = undefined;
}

async function updatePreview() {
  const animation = rigPanel.previewing ? doc.snapshot.animations.get(rigPanel.previewing) : undefined;
  if (!animation) showHeldMesh();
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
  // most results arrive in well under a second; say so when one doesn't (wraps take long)
  const started = performance.now();
  clearInterval(busyTimer);
  busyTimer = window.setInterval(() => {
    const seconds = (performance.now() - started) / 1000;
    if (seconds > 0.3) setStatus(`Generating… ${seconds.toFixed(0)} s`);
  }, 250);
}
let busyTimer = 0;

engine.onResult = (result: GenerateResult) => {
  inFlight = false;
  clearInterval(busyTimer);
  latestMeshId = result.id;
  texturedId = 0;
  thumbnails.update(result.previews);
  // While a clip plays, keep it playing until the new mesh is rigged and its clip made
  // (onTexture, then updatePreview), so the preview runs on while you edit.
  if (viewer.animating && rigPanel.previewing && !frameNext) {
    heldMesh = result.mesh;
  } else {
    heldMesh = undefined;
    viewer.setMesh(result.mesh, { frame: frameNext });
  }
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
  heldMesh = undefined;
  if (result.status === 1 && result.mesh) {
    texturedId = result.id;
    viewer.setTexturedMesh(result.mesh);
    rigPanel.meshChanged();
    ui.textureMs.textContent = `${result.engineMs.toFixed(0)} ms`;
    if (result.mesh.rigError) setStatus(`Rig: ${result.mesh.rigError}`, true);
    else if (rigPanel.rigType !== 'None' && !result.mesh.rig) setStatus('Rig: assign bones to edges to rig the model', true);
    void updatePreview();
  } else if (result.status === 0) {
    showHeldMesh();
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
  thumbnails.clear(); // the engine's cache is reset too, so all come again
  parts.setDocument(doc);
  rigPanel.setDocument(doc);
  scene.setDocument(doc);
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
  // (the edit that uses it follows, and its generation waits for these)
  if (kind === 'assets') return engine.setAssets(doc.assets);
  if (kind === 'reference') {
    updateChrome();
    return void showReference();
  }
  skeleton.documentChanged();
  parts.render();
  rigPanel.documentChanged();
  scene.update();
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
    const image = await referenceImageBytes(file);
    // dropped when the document was switched or the reference set again meanwhile
    if (target === doc && edit === referenceEdit) doc.setReferenceImage(image);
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

/** The model as .glb; rigged, with its skin and every animation, or only `animationId`'s. */
async function exportGlb(animationId?: string) {
  if (!viewer.triangleCount) return setStatus('Nothing to export yet', true);
  // Rigged: with the skin and every animation (as the desktop's glTF export).
  const rig = viewer.rig;
  const clips = [];
  const only = animationId ? doc.snapshot.animations.get(animationId) : undefined;
  if (animationId && !rig) return setStatus('Export: the model is not rigged yet', true);
  if (rig) {
    const forId = texturedId;
    for (const animation of only ? [only] : doc.snapshot.animations.values()) {
      const { id: _id, name, type, ...params } = animation;
      const result = await engine.animate(forId, type, params);
      if (result.status === 1 && result.clip) clips.push(toThreeClip(name, rig, result.clip));
      else return setStatus(`Export: animation ${name} failed (${result.log || 'the model changed'})`, true);
    }
  } else if (rigPanel.rigType !== 'None' && wantsTextureJob()) {
    setStatus('Exporting without the rig: it is not ready yet', true);
  }
  const file = only ? `${baseName()}-${(only.name || only.type).replace(/[^\w.-]+/g, '_')}` : baseName();
  download(await viewer.exportGlb(baseName(), clips), `${file}.glb`);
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
  scene.update();
};
ui.bones.onchange = () => (viewer.bones = ui.bones.checked);
// For poking at the app from the console in development.
if (import.meta.env.DEV) Object.assign(window, { dust3d: { get doc() { return doc; }, viewer, skeleton, rigPanel, engine, scene, thumbnails } });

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
ui.exportGlb.onclick = () => void exportGlb();
ui.modeSelect.onclick = () => setMode('select');
ui.modeAdd.onclick = () => setMode('add');
ui.undo.onclick = () => doc.undo();
ui.redo.onclick = () => doc.redo();
ui.wireframe.onchange = () => {
  viewer.wireframe = ui.wireframe.checked;
  ui.wireframeWidth.hidden = !ui.wireframe.checked;
};
ui.wireframeWidth.value = localStorage.getItem('dust3d.wireframeWidth') ?? ui.wireframeWidth.value;
viewer.wireframeWidth = Number(ui.wireframeWidth.value);
ui.wireframeWidth.oninput = () => {
  viewer.wireframeWidth = Number(ui.wireframeWidth.value);
  localStorage.setItem('dust3d.wireframeWidth', ui.wireframeWidth.value);
};
ui.texture.onchange = textureToggled;
ui.help.onclick = () => ui.helpDialog.showModal();
ui.select.onchange = () => ui.select.value && openUrl(ui.select.value);

// Unsaved changes: ask before leaving. Not in development, where it would block reloads
// (yours and Vite's after a code change).
if (!import.meta.env.DEV) {
  window.addEventListener('beforeunload', (e) => {
    if (doc.modified) e.preventDefault();
  });
}

// ---------------------------------------------------------------------------------
// Layout: side by side or overlaid (the desktop's), and the panes' sizes.

const toolstripWidth = () => ui.workspace.querySelector<HTMLElement>('.toolstrip')!.offsetWidth;
splitter(ui.splitSkeleton, {
  axis: 'x',
  key: 'dust3d.size.skeleton',
  direction: 1,
  min: 220,
  max: () => ui.workspace.clientWidth - toolstripWidth() - ui.parts.offsetWidth - 220,
  current: () => ui.skeleton.offsetWidth,
  apply: (size) => ui.workspace.style.setProperty('--skeleton-width', size === undefined ? '' : `${size}px`),
});
splitter(ui.splitParts, {
  axis: 'x',
  key: 'dust3d.size.parts',
  direction: -1,
  min: 200,
  max: () => Math.max(200, Math.min(640, ui.workspace.clientWidth / 2)),
  current: () => ui.parts.offsetWidth,
  apply: (size) => ui.workspace.style.setProperty('--parts-width', size === undefined ? '' : `${size}px`),
});
splitter(treeSplitter, {
  axis: 'y',
  key: 'dust3d.size.tree',
  direction: 1,
  min: 90,
  max: () => partsPage.clientHeight - 120,
  current: () => treeContainer.offsetHeight,
  apply: (size) => (treeContainer.style.flex = size === undefined ? '' : `0 0 ${size}px`),
});

function setOverlay(on: boolean) {
  ui.workspace.classList.toggle('overlay', on);
  ui.layoutToggle.setAttribute('aria-pressed', String(on));
  localStorage.setItem('dust3d.layout', on ? 'overlay' : 'split');
}
setOverlay(localStorage.getItem('dust3d.layout') === 'overlay');
ui.layoutToggle.onclick = () => setOverlay(!ui.workspace.classList.contains('overlay'));
// Overlaid, Alt hands the pointer to the 3D view under the skeleton (orbit, pick, zoom).
const orbitKey = (e: KeyboardEvent) => ui.workspace.classList.toggle('orbit', e.altKey);
window.addEventListener('keydown', orbitKey);
window.addEventListener('keyup', orbitKey);
window.addEventListener('blur', () => ui.workspace.classList.remove('orbit'));

// The desktop's axis and radius locks (document.ts editLocks).
const lockButtons: [keyof typeof editLocks, HTMLButtonElement][] = [
  ['x', ui.lockX],
  ['y', ui.lockY],
  ['z', ui.lockZ],
  ['radius', ui.lockRadius],
];
function toggleLock(lock: keyof typeof editLocks) {
  editLocks[lock] = !editLocks[lock];
  for (const [name, button] of lockButtons) button.setAttribute('aria-pressed', String(editLocks[name]));
  const on = lockButtons.filter(([name]) => editLocks[name]).map(([name]) => (name === 'radius' ? 'radius' : name.toUpperCase()));
  setStatus(on.length ? `Locked: ${on.join(', ')}` : 'Locks off');
}
for (const [name, button] of lockButtons) button.onclick = () => toggleLock(name);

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
    case 'x':
    case 'y':
    case 'z':
      return handled(), toggleLock(e.key as 'x' | 'y' | 'z');
    case 'enter':
      if (!rigContainer.hidden && rigPanel.assignSelectedEdges()) handled();
      return;
    case 'a': return handled(), setMode('add');
    case 's': return handled(), setMode('select');
    case 'f': return handled(), skeleton.fit();
    case 'w':
      ui.wireframe.checked = !ui.wireframe.checked;
      ui.wireframe.onchange!(new Event('change'));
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

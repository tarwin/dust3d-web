// Pictures of a generated mesh for an agent: a sheet of orthographic views (and a
// three-quarter one), seam close-ups, animation strips. Rendered offscreen with a
// renderer of its own, so the editor's view is untouched; returned as PNG bytes.
//
// Mesh space: +Y up, +Z the creature's front, +X its left.

import * as THREE from 'three';

export type ViewName = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'three_quarter';
export const VIEW_NAMES: ViewName[] = ['front', 'back', 'left', 'right', 'top', 'bottom', 'three_quarter'];

/** Direction from the model's centre to the camera, and the camera's up. */
const VIEWS: Record<ViewName, { dir: [number, number, number]; up: [number, number, number]; label: string }> = {
  front: { dir: [0, 0, 1], up: [0, 1, 0], label: 'front (+Z toward you, +X on the right of the image)' },
  back: { dir: [0, 0, -1], up: [0, 1, 0], label: 'back (-Z toward you)' },
  left: { dir: [1, 0, 0], up: [0, 1, 0], label: 'left side (+X toward you, front to the left)' },
  right: { dir: [-1, 0, 0], up: [0, 1, 0], label: 'right side (-X toward you, front to the right)' },
  top: { dir: [0, 1, 0], up: [0, 0, -1], label: 'top (+Y toward you, front down)' },
  bottom: { dir: [0, -1, 0], up: [0, 0, 1], label: 'bottom (-Y toward you)' },
  three_quarter: { dir: [0.55, 0.35, 1], up: [0, 1, 0], label: 'three-quarter (front-left, above)' },
};

export interface RenderMesh {
  /** xyz per triangle corner */
  positions: Float32Array;
  /** rgba per triangle corner */
  colors?: Float32Array;
}

export interface Marker {
  at: [number, number, number];
  radius: number;
  color: string;
  label?: string;
}

export interface Bone {
  head: [number, number, number];
  tail: [number, number, number];
}

let renderer: THREE.WebGLRenderer | undefined;
function getRenderer(): THREE.WebGLRenderer {
  if (!renderer) {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, canvas: document.createElement('canvas') });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  }
  return renderer;
}

function sceneOf(mesh: RenderMesh, markers: Marker[], bones: Bone[], wireframe: boolean) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x30343c);
  scene.add(new THREE.HemisphereLight(0xe6ecff, 0x3a3530, 1.7));
  const key = new THREE.DirectionalLight(0xffffff, 1.8);
  key.position.set(2, 3, 2.5);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xbfcfff, 0.8);
  fill.position.set(-2, 1, -2.5);
  scene.add(fill);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  if (mesh.colors?.length) geometry.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 4));
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({
    vertexColors: !!mesh.colors?.length,
    color: mesh.colors?.length ? 0xffffff : 0xb8b8b8,
    roughness: 0.85,
    flatShading: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  scene.add(new THREE.Mesh(geometry, material));
  if (wireframe) {
    const lines = new THREE.LineSegments(new THREE.WireframeGeometry(geometry), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18 }));
    scene.add(lines);
  }
  for (const m of markers) {
    const ring = new THREE.Mesh(new THREE.SphereGeometry(m.radius, 16, 12), new THREE.MeshBasicMaterial({ color: m.color, transparent: true, opacity: 0.45, depthTest: false }));
    ring.position.set(...m.at);
    ring.renderOrder = 2;
    scene.add(ring);
  }
  if (bones.length) {
    const points: number[] = [];
    for (const b of bones) points.push(...b.head, ...b.tail);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    const segs = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffd040, depthTest: false }));
    segs.renderOrder = 3;
    scene.add(segs);
    const joints = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xff6030, size: 6, sizeAttenuation: false, depthTest: false }));
    joints.renderOrder = 3;
    scene.add(joints);
  }
  return { scene, dispose: () => scene.traverse((o) => {
    const x = o as THREE.Mesh;
    x.geometry?.dispose();
    const mat = x.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
    else mat?.dispose();
  }) };
}

function boxOf(positions: Float32Array, extra: Marker[] = []): THREE.Box3 {
  const box = new THREE.Box3();
  if (positions.length) box.setFromBufferAttribute(new THREE.BufferAttribute(positions, 3));
  for (const m of extra) box.expandByPoint(new THREE.Vector3(...m.at));
  if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
  return box;
}

/** An orthographic camera looking at `center` from `dir`, showing a sphere of `radius`. */
function cameraFor(view: ViewName, center: THREE.Vector3, radius: number, aspect = 1): THREE.Camera {
  const v = VIEWS[view];
  const dir = new THREE.Vector3(...v.dir).normalize();
  if (view === 'three_quarter') {
    const cam = new THREE.PerspectiveCamera(30, aspect, radius / 100, radius * 100);
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(15));
    cam.position.copy(center).addScaledVector(dir, distance * 1.02);
    cam.up.set(...v.up);
    cam.lookAt(center);
    return cam;
  }
  const r = radius * 1.08;
  const cam = new THREE.OrthographicCamera(-r * aspect, r * aspect, r, -r, 0.001, radius * 20);
  cam.position.copy(center).addScaledVector(dir, radius * 5);
  cam.up.set(...v.up);
  cam.lookAt(center);
  return cam;
}

function render(scene: THREE.Scene, camera: THREE.Camera, size: number): HTMLCanvasElement {
  const r = getRenderer();
  r.setPixelRatio(1);
  r.setSize(size, size, false);
  r.render(scene, camera);
  return r.domElement;
}

interface Tile {
  image: CanvasImageSource;
  label: string;
}

/** Tiles in a grid with captions, as PNG bytes. */
async function sheet(tiles: Tile[], size: number, columns: number, title?: string, footer?: string): Promise<Uint8Array> {
  const rows = Math.ceil(tiles.length / columns);
  const caption = 18;
  const head = title ? 26 : 0;
  const foot = footer ? 20 : 0;
  const canvas = document.createElement('canvas');
  canvas.width = columns * size;
  canvas.height = head + rows * (size + caption) + foot;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#1d1f24';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.font = '12px system-ui, sans-serif';
  g.textBaseline = 'middle';
  if (title) {
    g.fillStyle = '#ffffff';
    g.font = 'bold 14px system-ui, sans-serif';
    g.fillText(title, 8, head / 2);
    g.font = '12px system-ui, sans-serif';
  }
  tiles.forEach((t, i) => {
    const [x, y] = [(i % columns) * size, head + Math.floor(i / columns) * (size + caption)];
    g.drawImage(t.image, x, y, size, size);
    g.fillStyle = '#c8ccd4';
    g.fillText(t.label, x + 6, y + size + caption / 2, size - 12);
    g.strokeStyle = '#44484f';
    g.strokeRect(x + 0.5, y + 0.5, size - 1, size + caption - 1);
  });
  if (footer) {
    g.fillStyle = '#9aa0aa';
    g.fillText(footer, 8, canvas.height - foot / 2, canvas.width - 16);
  }
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encoding failed'))), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Draws each view into a bitmap now (the renderer's canvas is reused). */
async function snap(scene: THREE.Scene, camera: THREE.Camera, size: number): Promise<ImageBitmap> {
  return createImageBitmap(render(scene, camera, size));
}

export interface ViewsOptions {
  views?: ViewName[];
  size?: number;
  wireframe?: boolean;
  markers?: Marker[];
  bones?: Bone[];
  title?: string;
}

/** A sheet of views of the mesh (default: front, left, top, three-quarter). */
export async function renderViews(mesh: RenderMesh, options: ViewsOptions = {}): Promise<Uint8Array> {
  const { views = ['front', 'left', 'top', 'three_quarter'], size = 384, wireframe = false, markers = [], bones = [], title } = options;
  const box = boxOf(mesh.positions);
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.01);
  const { scene, dispose } = sceneOf(mesh, markers, bones, wireframe);
  try {
    const tiles: Tile[] = [];
    for (const view of views) tiles.push({ image: await snap(scene, cameraFor(view, center, radius), size), label: VIEWS[view].label });
    const s = box.getSize(new THREE.Vector3());
    const footer = `size x ${s.x.toFixed(3)}  y ${s.y.toFixed(3)}  z ${s.z.toFixed(3)}; bounds x ${box.min.x.toFixed(3)}..${box.max.x.toFixed(3)}  y ${box.min.y.toFixed(3)}..${box.max.y.toFixed(3)}  z ${box.min.z.toFixed(3)}..${box.max.z.toFixed(3)}`;
    return await sheet(tiles, size, Math.min(views.length, views.length === 4 ? 2 : 3), title, footer);
  } finally {
    dispose();
  }
}

/** Close-ups of points of interest (seams), each from outside the model toward the point. */
export async function renderCloseUps(mesh: RenderMesh, spots: Marker[], options: { size?: number; title?: string } = {}): Promise<Uint8Array> {
  const { size = 256, title } = options;
  const box = boxOf(mesh.positions);
  const center = box.getCenter(new THREE.Vector3());
  const { scene, dispose } = sceneOf(mesh, spots.map((s) => ({ ...s, radius: s.radius * 0.15 })), [], true);
  try {
    const tiles: Tile[] = [];
    for (const s of spots.slice(0, 12)) {
      const at = new THREE.Vector3(...s.at);
      let dir = at.clone().sub(center);
      if (dir.lengthSq() < 1e-8) dir = new THREE.Vector3(0, 0, 1);
      dir.normalize().add(new THREE.Vector3(0.2, 0.25, 0.3)).normalize();
      const r = Math.max(s.radius * 1.3, 0.02);
      const cam = new THREE.PerspectiveCamera(30, 1, r / 50, r * 200);
      cam.position.copy(at).addScaledVector(dir, r / Math.sin(THREE.MathUtils.degToRad(15)));
      cam.lookAt(at);
      tiles.push({ image: await snap(scene, cam, size), label: s.label ?? '' });
    }
    return await sheet(tiles, size, Math.min(4, tiles.length || 1), title);
  } finally {
    dispose();
  }
}

/** Frames of an animation side by side, all from one view and framing. */
export async function renderStrip(frames: { positions: Float32Array; label: string }[], colors: Float32Array | undefined, options: { view?: ViewName; size?: number; title?: string } = {}): Promise<Uint8Array> {
  const { view = 'three_quarter', size = 256, title } = options;
  const box = new THREE.Box3();
  for (const f of frames) box.union(boxOf(f.positions));
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.01);
  const camera = cameraFor(view, center, radius);
  const tiles: Tile[] = [];
  for (const f of frames) {
    const { scene, dispose } = sceneOf({ positions: f.positions, colors }, [], [], false);
    // a ground line, so lifting off and sinking read at a glance
    const ground = new THREE.GridHelper(radius * 4, 8, 0x60666f, 0x484c54);
    ground.position.y = 0;
    scene.add(ground);
    try {
      tiles.push({ image: await snap(scene, camera, size), label: f.label });
    } finally {
      dispose();
    }
  }
  return sheet(tiles, size, Math.min(4, tiles.length || 1), title);
}

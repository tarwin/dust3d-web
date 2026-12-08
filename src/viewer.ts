// Three.js preview of the generated mesh: smooth-shaded body with vertex colours, plus
// the quad/triangle face edges Dust3D draws as its wireframe. Once the engine has
// textured the mesh, the UV-mapped mesh and its texture maps; once it has rigged it, a
// skinned mesh on the rig's skeleton, which plays the document's animations.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { AnimationClipData, MeshBuffers, RgbaImage, RigData, TexturedMesh } from './engine/protocol.ts';

function dataTexture(image: RgbaImage, colorSpace: THREE.ColorSpace): THREE.DataTexture {
  const texture = new THREE.DataTexture(image.data, image.width, image.height, THREE.RGBAFormat);
  texture.colorSpace = colorSpace;
  // rows come top first, which is glTF's (and Dust3D's) UV origin
  texture.flipY = false;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function geometryOf(mesh: MeshBuffers): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 4));
  geometry.computeBoundingSphere();
  return geometry;
}

/** A skinned mesh on the rig's skeleton, in the rig's (grounded) space. */
function buildSkinned(geometry: THREE.BufferGeometry, rig: RigData, material: THREE.Material): THREE.SkinnedMesh {
  const skinned = geometry.clone();
  skinned.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(Uint16Array.from(rig.skinJoints), 4));
  skinned.setAttribute('skinWeight', new THREE.Float32BufferAttribute(rig.skinWeights, 4));
  const world = rig.bones.map((_, i) => new THREE.Matrix4().fromArray(rig.boneMatrices, i * 32));
  const inverses = rig.bones.map((_, i) => new THREE.Matrix4().fromArray(rig.boneMatrices, i * 32 + 16));
  const index = new Map(rig.bones.map((bone, i) => [bone.name, i]));
  const bones = rig.bones.map((bone) => Object.assign(new THREE.Bone(), { name: bone.name }));
  const mesh = new THREE.SkinnedMesh(skinned, material);
  rig.bones.forEach((bone, i) => {
    const parent = index.get(bone.parent);
    // local = parent world⁻¹ × world
    const local = parent === undefined ? world[i].clone() : world[parent].clone().invert().multiply(world[i]);
    local.decompose(bones[i].position, bones[i].quaternion, bones[i].scale);
    (parent === undefined ? mesh : bones[parent]).add(bones[i]);
  });
  mesh.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4());
  return mesh;
}

/** A Three.js clip from the engine's per-frame bone world matrices. */
export function toThreeClip(name: string, rig: RigData, clip: AnimationClipData): THREE.AnimationClip {
  const boneCount = rig.bones.length;
  const stride = 1 + boneCount * 16;
  const index = new Map(rig.bones.map((bone, i) => [bone.name, i]));
  const parents = rig.bones.map((bone) => index.get(bone.parent));
  const times = new Float32Array(clip.frames);
  const positions = rig.bones.map(() => new Float32Array(clip.frames * 3));
  const rotations = rig.bones.map(() => new Float32Array(clip.frames * 4));
  const scales = rig.bones.map(() => new Float32Array(clip.frames * 3));
  const world = rig.bones.map(() => new THREE.Matrix4());
  const local = new THREE.Matrix4();
  const inverse = new THREE.Matrix4();
  const [p, q, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  for (let f = 0; f < clip.frames; f++) {
    const at = f * stride;
    times[f] = clip.data[at];
    for (let b = 0; b < boneCount; b++) world[b].fromArray(clip.data, at + 1 + b * 16);
    for (let b = 0; b < boneCount; b++) {
      const parent = parents[b];
      if (parent === undefined) local.copy(world[b]);
      else local.multiplyMatrices(inverse.copy(world[parent]).invert(), world[b]);
      local.decompose(p, q, s);
      // keep quaternions on one hemisphere so interpolation takes the short way
      if (f > 0) {
        const r = rotations[b];
        if (r[f * 4 - 4] * q.x + r[f * 4 - 3] * q.y + r[f * 4 - 2] * q.z + r[f * 4 - 1] * q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      }
      p.toArray(positions[b], f * 3);
      q.toArray(rotations[b], f * 4);
      s.toArray(scales[b], f * 3);
    }
  }
  const tracks: THREE.KeyframeTrack[] = [];
  rig.bones.forEach((bone, b) => {
    tracks.push(new THREE.VectorKeyframeTrack(`${bone.name}.position`, times, positions[b]));
    tracks.push(new THREE.QuaternionKeyframeTrack(`${bone.name}.quaternion`, times, rotations[b]));
    tracks.push(new THREE.VectorKeyframeTrack(`${bone.name}.scale`, times, scales[b]));
  });
  return new THREE.AnimationClip(name, clip.duration, tracks);
}

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  private controls: OrbitControls;
  /** Positions the model on the grid (see frameModel). */
  private model = new THREE.Group();
  /** The rigged mesh stands on y = 0; this undoes that so it lines up with the plain mesh. */
  private content = new THREE.Group();
  private body: THREE.Mesh;
  /** Face edges, in screen pixels wide (GL lines are always one pixel). */
  private edges: LineSegments2;
  private edgeMaterial: LineMaterial;
  private grid: THREE.GridHelper;
  private frame = 0;
  private container: HTMLElement;
  /** Re-aim at each new mesh until the user moves the camera. */
  private autoFrame = false;
  private plainMaterial: THREE.MeshStandardMaterial;
  private texturedMaterial?: THREE.MeshStandardMaterial;
  private textured?: TexturedMesh;
  private skinned?: THREE.SkinnedMesh;
  private skeletonHelper?: THREE.SkeletonHelper;
  private mixer?: THREE.AnimationMixer;
  private lastTick = 0;
  private showTexture = true;
  private showBones = false;
  private showWireframe = true;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x24272e);
    this.scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x3a3530, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 3, 2.5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x9fb8ff, 0.8);
    rim.position.set(-2, 1.5, -3);
    this.scene.add(rim);

    this.grid = new THREE.GridHelper(4, 40, 0x4a505c, 0x343842);
    this.scene.add(this.grid);

    this.plainMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.8,
      metalness: 0,
      // keep the edge lines on top of the faces they bound
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.body = new THREE.Mesh(new THREE.BufferGeometry(), this.plainMaterial);
    this.edgeMaterial = new LineMaterial({ color: 0x0b0d12, linewidth: 1.5, transparent: true, opacity: 0.6, worldUnits: false });
    this.edges = new LineSegments2(new LineSegmentsGeometry(), this.edgeMaterial);
    this.content.add(this.body, this.edges);
    this.model.add(this.overlay);
    this.model.add(this.content);
    this.scene.add(this.model);

    this.camera.position.set(1.6, 1.1, 2.4);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => this.requestRender());
    this.controls.addEventListener('start', () => (this.autoFrame = false));

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  /**
   * The generated mesh as a binary glTF: with UVs and the texture maps when the texture
   * is showing (else vertex colours); rigged, with its skin and the given clips.
   */
  async exportGlb(name: string, clips: THREE.AnimationClip[] = []): Promise<ArrayBuffer> {
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const useTexture = this.showTexture && !!this.texturedMaterial;
    let material: THREE.MeshStandardMaterial;
    if (useTexture) {
      material = this.texturedMaterial!.clone();
      material.polygonOffset = false;
      // glTF keeps roughness (G) and metalness (B) in one texture, as our ORM map does. Give
      // the exporter that one texture for both: with only one of them set it would merge
      // them on a canvas, and it cannot draw a DataTexture's pixels there.
      const orm = material.roughnessMap ?? material.metalnessMap;
      if (orm) material.roughnessMap = material.metalnessMap = orm;
    } else {
      material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
    }
    const geometry = this.body.geometry.clone();
    if (useTexture) geometry.deleteAttribute('color'); // the texture carries the colour
    else geometry.deleteAttribute('uv');
    const rig = this.textured?.rig;
    const object = rig ? buildSkinned(geometry, rig, material) : new THREE.Mesh(geometry, material);
    object.name = name;
    const result = await new GLTFExporter().parseAsync(object, { binary: true, animations: rig ? clips : [] });
    return result as ArrayBuffer;
  }

  // ---------------------------------------------------------------------------------
  // For editing in the 3D view (see editor/scene-edit.ts). "Local" is the core's space,
  // (x - originX, originY - y, originZ - z): the model group's, since the content offset
  // undoes the ground offset a rigged mesh carries.

  /** Drawn in the mesh's space, on top of it. */
  readonly overlay = new THREE.Group();

  get element(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /** Orbiting off while something in the scene is being dragged. */
  set orbit(enabled: boolean) {
    this.controls.enabled = enabled;
  }

  redraw() {
    this.requestRender();
  }

  /** The mesh point under a client position, in local space. */
  pickMesh(clientX: number, clientY: number): THREE.Vector3 | undefined {
    const ray = this.rayAt(clientX, clientY);
    const target = this.skinned ?? this.body;
    const hit = ray.intersectObject(target, false)[0];
    return hit ? this.model.worldToLocal(hit.point.clone()) : undefined;
  }

  /** A local point in client pixels (z > 1: behind the camera). */
  project(local: THREE.Vector3): { x: number; y: number; z: number } {
    const p = this.model.localToWorld(local.clone()).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + ((p.x + 1) / 2) * rect.width, y: rect.top + ((1 - p.y) / 2) * rect.height, z: p.z };
  }

  /** Client pixels per local unit at a local point (for screen-sized handles). */
  pixelsPerUnit(local: THREE.Vector3): number {
    const world = this.model.localToWorld(local.clone());
    const distance = world.distanceTo(this.camera.position);
    const height = this.renderer.domElement.getBoundingClientRect().height;
    return height / (2 * distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
  }

  /** Where a client position meets the plane through `local` facing the camera, in local space. */
  onViewPlane(clientX: number, clientY: number, local: THREE.Vector3): THREE.Vector3 | undefined {
    const ray = this.rayAt(clientX, clientY);
    const through = this.model.localToWorld(local.clone());
    const normal = this.camera.getWorldDirection(new THREE.Vector3());
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, through);
    const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
    return hit ? this.model.worldToLocal(hit) : undefined;
  }

  private rayAt(clientX: number, clientY: number): THREE.Raycaster {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    return ray;
  }

  get triangleCount(): number {
    return (this.body.geometry.getAttribute('position')?.count ?? 0) / 3;
  }

  /** The rigged mesh showing (positions per triangle corner, in the rig's space), if any. */
  get riggedMesh(): { positions: Float32Array; rig: RigData } | undefined {
    const t = this.textured;
    return t?.rig ? { positions: t.positions, rig: t.rig } : undefined;
  }

  /** The rig of the mesh showing, if it is rigged. */
  get rig(): RigData | undefined {
    return this.textured?.rig;
  }

  set wireframe(visible: boolean) {
    this.showWireframe = visible;
    this.updateVisibility();
  }

  /** Edge line width in CSS pixels. */
  set wireframeWidth(px: number) {
    this.edgeMaterial.linewidth = px;
    // wider lines read darker; keep thin ones from vanishing
    this.edgeMaterial.opacity = Math.min(0.85, 0.45 + px * 0.12);
    this.requestRender();
  }

  /** Texture maps (when textured) or vertex colours. */
  set texture(visible: boolean) {
    this.showTexture = visible;
    this.applyMaterial();
  }

  set bones(visible: boolean) {
    this.showBones = visible;
    this.updateVisibility();
  }

  /**
   * Swap in a newly generated mesh (vertex colours, not rigged). frame: 'once' re-aims
   * the camera (an opened document); 'follow' re-aims now and at later meshes until the
   * user takes the camera (a document being built from nothing).
   */
  setMesh(mesh: MeshBuffers, { frame }: { frame?: 'once' | 'follow' } = {}) {
    if (frame === 'follow') this.autoFrame = true;
    this.stopAnimation();
    this.dropRig();
    this.disposeTextured();
    this.textured = undefined;
    this.content.position.y = 0;
    this.setGeometry(mesh);
    this.applyMaterial();
    // the rigged mesh was standing in for the body: show the body again
    this.updateVisibility();
    if (frame === 'once' || this.autoFrame) this.frameModel();
    this.requestRender();
  }

  /** Swap in the UV-mapped (and maybe rigged) mesh and its texture maps, for the mesh last set. */
  setTexturedMesh(mesh: TexturedMesh) {
    this.stopAnimation();
    this.dropRig();
    this.disposeTextured();
    this.textured = mesh;
    this.setGeometry(mesh);
    this.body.geometry.setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
    const material = new THREE.MeshStandardMaterial({
      map: dataTexture(mesh.color, THREE.SRGBColorSpace),
      roughness: mesh.orm && mesh.hasRoughness ? 1 : 0.8,
      metalness: mesh.orm && mesh.hasMetalness ? 1 : 0,
      transparent: mesh.alpha,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    if (mesh.normal) material.normalMap = dataTexture(mesh.normal, THREE.NoColorSpace);
    if (mesh.orm) {
      const orm = dataTexture(mesh.orm, THREE.NoColorSpace);
      if (mesh.hasRoughness) material.roughnessMap = orm;
      if (mesh.hasMetalness) material.metalnessMap = orm;
      if (mesh.hasOcclusion) material.aoMap = orm;
    }
    this.texturedMaterial = material;
    this.content.position.y = -(mesh.rig?.groundOffset ?? 0);
    if (mesh.rig) {
      this.skinned = buildSkinned(this.body.geometry, mesh.rig, material);
      this.skeletonHelper = new THREE.SkeletonHelper(this.skinned);
      (this.skeletonHelper.material as THREE.LineBasicMaterial).depthTest = false;
      this.skeletonHelper.renderOrder = 1;
      this.content.add(this.skinned, this.skeletonHelper);
    }
    this.applyMaterial();
    this.updateVisibility();
  }

  /** Play a clip on the rigged mesh, looping; undefined returns to the rest pose. */
  playAnimation(clip: THREE.AnimationClip | undefined) {
    this.stopAnimation();
    if (!clip || !this.skinned) return this.updateVisibility();
    this.mixer = new THREE.AnimationMixer(this.skinned);
    this.mixer.clipAction(clip).play();
    this.lastTick = performance.now();
    this.updateVisibility();
  }

  get animating(): boolean {
    return !!this.mixer;
  }

  private stopAnimation() {
    if (!this.mixer) return;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    this.mixer = undefined;
    this.skinned?.skeleton.pose();
    this.requestRender();
  }

  private dropRig() {
    if (this.skinned) {
      this.content.remove(this.skinned);
      this.skinned.geometry.dispose();
      this.skinned.skeleton.dispose();
      this.skinned = undefined;
    }
    if (this.skeletonHelper) {
      this.content.remove(this.skeletonHelper);
      this.skeletonHelper.dispose();
      this.skeletonHelper = undefined;
    }
  }

  private applyMaterial() {
    const material = this.showTexture && this.texturedMaterial ? this.texturedMaterial : this.plainMaterial;
    this.body.material = material;
    if (this.skinned) this.skinned.material = material;
    this.requestRender();
  }

  private updateVisibility() {
    // Rigged: the skinned mesh stands in for the body (identical at rest); the face
    // edges do not follow the skin, so they hide while a clip plays.
    this.body.visible = !this.skinned;
    if (this.skinned) this.skinned.visible = true;
    if (this.skeletonHelper) this.skeletonHelper.visible = this.showBones;
    this.edges.visible = this.showWireframe && !this.mixer;
    // the skeleton handles are at rest: hidden while a clip moves the mesh away from them
    this.overlay.visible = !this.mixer;
    this.requestRender();
  }

  private disposeTextured() {
    const material = this.texturedMaterial;
    if (!material) return;
    const maps = new Set([material.map, material.normalMap, material.roughnessMap, material.metalnessMap, material.aoMap]);
    for (const map of maps) map?.dispose();
    material.dispose();
    this.texturedMaterial = undefined;
  }

  private setGeometry(mesh: MeshBuffers) {
    this.body.geometry.dispose();
    this.body.geometry = geometryOf(mesh);
    const lines = new LineSegmentsGeometry();
    if (mesh.edges.length) lines.setPositions(mesh.edges);
    this.edges.geometry.dispose();
    this.edges.geometry = lines;
  }

  private frameModel() {
    const box = new THREE.Box3().setFromBufferAttribute(this.body.geometry.getAttribute('position') as THREE.BufferAttribute);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    // Stand the model on the grid, centred over the origin.
    this.model.position.set(-center.x, -box.min.y, -center.z);
    const radius = Math.max(size.length() / 2, 0.05);
    this.grid.scale.setScalar(Math.max(radius, 0.25));
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const target = new THREE.Vector3(0, size.y / 2, 0);
    const direction = new THREE.Vector3(0.55, 0.35, 1).normalize();
    this.camera.position.copy(target).addScaledVector(direction, distance * 1.05);
    this.camera.near = distance / 100;
    this.camera.far = distance * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(target);
    this.controls.update();
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.edgeMaterial.resolution.set(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Resizing clears the canvas: draw again now (a resize observer runs before the
    // page is painted), not on the next frame, or a blank frame flickers through.
    this.renderer.render(this.scene, this.camera);
  }

  private requestRender() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      let again = this.controls.update(); // damping keeps moving for a few frames after input
      if (this.mixer) {
        const now = performance.now();
        this.mixer.update(Math.min((now - this.lastTick) / 1000, 0.1));
        this.lastTick = now;
        again = true;
      }
      if (again) this.requestRender();
      this.renderer.render(this.scene, this.camera);
    });
  }
}

// Three.js preview of the generated mesh: smooth-shaded body with vertex colours (or,
// once the engine has textured it, the UV-mapped mesh and its texture maps), plus the
// quad/triangle face edges Dust3D draws as its wireframe.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { MeshBuffers, RgbaImage, TexturedMesh } from './engine/protocol.ts';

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

export class Viewer {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  private controls: OrbitControls;
  private model = new THREE.Group();
  private body: THREE.Mesh;
  private edges: THREE.LineSegments;
  private grid: THREE.GridHelper;
  private frame = 0;
  private container: HTMLElement;
  /** Re-aim at each new mesh until the user moves the camera. */
  private autoFrame = false;
  private plainMaterial: THREE.MeshStandardMaterial;
  private texturedMaterial?: THREE.MeshStandardMaterial;
  /** Whether a textured mesh is showing (else vertex colours). */
  textured = false;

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
    this.edges = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x0b0d12, transparent: true, opacity: 0.45 }),
    );
    this.model.add(this.body, this.edges);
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
   * The generated mesh as a binary glTF: with UVs and the texture maps when the
   * textured mesh is showing, else with vertex colours.
   */
  async exportGlb(name: string): Promise<ArrayBuffer> {
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    let material: THREE.MeshStandardMaterial;
    if (this.textured && this.texturedMaterial) {
      material = this.texturedMaterial.clone();
      material.polygonOffset = false;
    } else {
      material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
    }
    const geometry = this.body.geometry.clone();
    if (this.textured) geometry.deleteAttribute('color'); // the texture carries the colour
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    const result = await new GLTFExporter().parseAsync(mesh, { binary: true });
    return result as ArrayBuffer;
  }

  get triangleCount(): number {
    return (this.body.geometry.getAttribute('position')?.count ?? 0) / 3;
  }

  set wireframe(visible: boolean) {
    this.edges.visible = visible;
    this.requestRender();
  }

  /**
   * Swap in a newly generated mesh. frame: 'once' re-aims the camera (an opened
   * document); 'follow' re-aims now and at later meshes until the user takes the
   * camera (a document being built from nothing).
   */
  setMesh(mesh: MeshBuffers, { frame }: { frame?: 'once' | 'follow' } = {}) {
    if (frame === 'follow') this.autoFrame = true;
    this.setGeometry(mesh);
    this.body.material = this.plainMaterial;
    this.textured = false;

    if (frame === 'once' || this.autoFrame) this.frameModel();
    this.requestRender();
  }

  /** Swap in the UV-mapped mesh and its texture maps (for the mesh last set). */
  setTexturedMesh(mesh: TexturedMesh) {
    this.setGeometry(mesh);
    (this.body.geometry as THREE.BufferGeometry).setAttribute('uv', new THREE.BufferAttribute(mesh.uvs, 2));
    this.disposeTextured();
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
    this.body.material = material;
    this.textured = true;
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
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(mesh.colors, 4));
    geometry.computeBoundingSphere();
    this.body.geometry.dispose();
    this.body.geometry = geometry;

    const lines = new THREE.BufferGeometry();
    lines.setAttribute('position', new THREE.BufferAttribute(mesh.edges, 3));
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
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  private requestRender() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      // damping keeps the controls moving for a few frames after input
      if (this.controls.update()) this.requestRender();
      this.renderer.render(this.scene, this.camera);
    });
  }
}

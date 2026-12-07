// Part and group thumbnails, as the desktop's parts panel shows them: the core's preview
// mesh of each component (sent with each generation, for the components it rebuilt),
// rendered once into a small image and drawn into the panel's canvases from there.

import * as THREE from 'three';
import type { ComponentPreviews } from '../engine/protocol.ts';

const SIZE = 128; // device pixels; tiles show it at 64 CSS px or less

export class Thumbnails {
  /** Called after new thumbnails are ready. */
  onChange?: () => void;
  private images = new Map<string, HTMLCanvasElement>();
  private renderer?: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
  private mesh = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, flatShading: true }),
  );

  constructor() {
    this.scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x3a3530, 1.8));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 3, 2.5);
    this.scene.add(key, this.mesh);
  }

  /** Forgets every thumbnail (another document). */
  clear() {
    this.images.clear();
    this.onChange?.();
  }

  has(componentId: string): boolean {
    return this.images.has(componentId);
  }

  /** Takes a generation's previews: those components' thumbnails are replaced. */
  update(previews: ComponentPreviews) {
    if (!previews.components.length) return;
    let floatAt = 0;
    let indexAt = 0;
    for (const { id, vertices, indices } of previews.components) {
      const positions = previews.floats.subarray(floatAt, floatAt + vertices * 3);
      const colors = previews.floats.subarray(floatAt + vertices * 3, floatAt + vertices * 6);
      const triangles = previews.indices.subarray(indexAt, indexAt + indices);
      floatAt += vertices * 6;
      indexAt += indices;
      if (!indices) this.images.delete(id);
      else this.images.set(id, this.render(positions, colors, triangles));
    }
    this.onChange?.();
  }

  /** Draws the component's thumbnail into the canvas; false when it has none. */
  draw(componentId: string, canvas: HTMLCanvasElement): boolean {
    const image = this.images.get(componentId);
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!image) return false;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return true;
  }

  private render(positions: Float32Array, colors: Float32Array, triangles: Uint32Array): HTMLCanvasElement {
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(SIZE, SIZE, false);
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.setClearColor(0x000000, 0);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors.slice(), 3));
    geometry.setIndex(new THREE.BufferAttribute(triangles.slice(), 1));
    geometry.computeBoundingSphere();
    this.mesh.geometry.dispose();
    this.mesh.geometry = geometry;

    // the main view's angle (viewer.ts), fitted to the part
    const sphere = geometry.boundingSphere!;
    const radius = Math.max(sphere.radius, 1e-4);
    const distance = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.camera.position.copy(sphere.center).addScaledVector(new THREE.Vector3(0.55, 0.35, 1).normalize(), distance);
    this.camera.near = distance / 100;
    this.camera.far = distance * 3;
    this.camera.lookAt(sphere.center);
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);

    // copied out in the same task, before the drawing buffer is cleared
    const image = document.createElement('canvas');
    image.width = image.height = SIZE;
    image.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0);
    return image;
  }
}

/** A cut face's outline as a thumbnail (the desktop's cut-face preview image). */
export function drawCutFace(canvas: HTMLCanvasElement, points: [number, number][], color = '#c8ccd4') {
  const ctx = canvas.getContext('2d')!;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  if (points.length < 3) return;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-6);
  const scale = (Math.min(width, height) * 0.7) / span;
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    const px = width / 2 + (x - cx) * scale;
    const py = height / 2 - (y - cy) * scale; // y up in a cut face
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  });
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.fill();
  ctx.globalAlpha = 1;
}

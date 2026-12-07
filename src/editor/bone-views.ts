// The desktop's two rig previews (bone_manage_widget.cc): Template, the rig type's bones
// with the selected one highlighted; Skinned, the rigged model coloured by how much the
// selected bone moves each vertex (red: fully, blue: partly, grey: not at all), under the
// model's bones.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { RigData } from '../engine/protocol.ts';
import type { RigTemplate } from '../rig-templates.ts';

// Theme::green and Theme::red
const BONE = 0xaaebc4;
const SELECTED = 0xfc6621;

/** A small orbitable 3D view (orbit only; it fits what it shows). */
export class MiniView {
  readonly element: HTMLCanvasElement;
  private renderer?: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
  private controls: OrbitControls;
  private content = new THREE.Group();
  private frame = 0;

  constructor(className: string) {
    this.element = document.createElement('canvas');
    this.element.className = className;
    this.scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x3a3530, 1.8));
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(2, 3, 2.5);
    this.scene.add(key, this.content);
    this.camera.position.set(1.4, 0.9, 2.4);
    this.controls = new OrbitControls(this.camera, this.element);
    this.controls.enableZoom = false;
    this.controls.enablePan = false;
    this.controls.addEventListener('change', () => this.render());
    // drawn at once, before the resized page is painted (a frame later would flicker)
    new ResizeObserver(() => this.draw()).observe(this.element);
  }

  /** Shows these objects (disposing what was there), framed to fit. */
  show(objects: THREE.Object3D[]) {
    for (const child of [...this.content.children]) {
      this.content.remove(child);
      child.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material?.dispose();
      });
    }
    this.content.add(...objects);
    const box = new THREE.Box3().setFromObject(this.content);
    if (!box.isEmpty()) {
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const radius = Math.max(sphere.radius, 1e-3);
      const distance = (radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * 1.05;
      const direction = this.camera.position.clone().sub(this.controls.target).normalize();
      this.controls.target.copy(sphere.center);
      this.camera.position.copy(sphere.center).addScaledVector(direction, distance);
      this.camera.near = distance / 100;
      this.camera.far = distance * 10;
      this.camera.updateProjectionMatrix();
      this.controls.update();
    }
    this.render();
  }

  private render() {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw() {
    cancelAnimationFrame(this.frame);
    const width = this.element.clientWidth;
    const height = this.element.clientHeight;
    if (!width || !height || !this.element.isConnected) return;
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.element, antialias: true, alpha: true });
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.setClearColor(0x000000, 0);
    }
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
  }
}

/** A bone as the desktop draws it: a slim double pyramid from head to tail. */
function boneShape(head: THREE.Vector3, tail: THREE.Vector3, color: number, onTop = false): THREE.Mesh | undefined {
  const length = head.distanceTo(tail);
  if (length < 1e-6) return undefined;
  const width = length * 0.1;
  const geometry = new THREE.BufferGeometry();
  // along +y, widest a fifth of the way up
  const w = width;
  const at = length * 0.2;
  const ring = [new THREE.Vector3(w, at, 0), new THREE.Vector3(0, at, w), new THREE.Vector3(-w, at, 0), new THREE.Vector3(0, at, -w)];
  const base = new THREE.Vector3(0, 0, 0);
  const tip = new THREE.Vector3(0, length, 0);
  const positions: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % 4];
    positions.push(...base.toArray(), ...b.toArray(), ...a.toArray(), ...a.toArray(), ...b.toArray(), ...tip.toArray());
  }
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.7, flatShading: true, depthTest: !onTop, transparent: onTop });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.copy(head);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tail.clone().sub(head).normalize());
  if (onTop) mesh.renderOrder = 1;
  return mesh;
}

/** The rig type's bones, the selected one highlighted. */
export function templateObjects(template: RigTemplate, selected: string | undefined): THREE.Object3D[] {
  return template.bones
    .map((b) => boneShape(new THREE.Vector3(...b.head), new THREE.Vector3(...b.tail), b.name === selected ? SELECTED : BONE))
    .filter((m): m is THREE.Mesh => !!m);
}

/**
 * The rigged model (positions per triangle corner, as the engine sends them), coloured by
 * the selected bone's weights, and its bones from parent to child.
 */
export function skinnedObjects(positions: Float32Array, rig: RigData, selected: string | undefined): THREE.Object3D[] {
  const index = selected ? rig.bones.findIndex((b) => b.name === selected) : -1;
  const corners = positions.length / 3;
  const colors = new Float32Array(corners * 3);
  for (let i = 0; i < corners; i++) {
    let weight = 0;
    if (index >= 0) for (let k = 0; k < 4; k++) if (rig.skinJoints[i * 4 + k] === index) weight += rig.skinWeights[i * 4 + k];
    if (weight > 0) colors.set([weight, 0, 1 - weight], i * 3);
    else colors.set([0.5, 0.5, 0.5], i * 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  const body = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide, transparent: true, opacity: 0.75, depthWrite: false }),
  );
  const out: THREE.Object3D[] = [body];
  const heads = rig.bones.map((_, i) => new THREE.Vector3(rig.boneMatrices[i * 32 + 12], rig.boneMatrices[i * 32 + 13], rig.boneMatrices[i * 32 + 14]));
  rig.bones.forEach((bone, i) => {
    const parent = rig.bones.findIndex((b) => b.name === bone.parent);
    if (parent < 0) return;
    const shape = boneShape(heads[parent], heads[i], rig.bones[parent].name === selected ? SELECTED : BONE, true);
    if (shape) out.push(shape);
  });
  return out;
}

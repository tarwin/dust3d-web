// The editable document: a Snapshot plus the .ds3 assets it was loaded with, the
// skeleton edits the editor makes, and undo/redo.
//
// Rules follow the desktop app (application/sources/document.cc):
//   - a node added on its own starts a new part, with a component for it in the root;
//   - a node added from another joins that node's part, linked by an edge;
//   - an edge between two parts merges the second into the first;
//   - removing nodes or edges that disconnect a part splits it.
// Where a part splits, the largest piece keeps the part's id (and so its cached mesh
// and any cut-face links to it) and the rest become new parts beside it.
//
// Positions are in Dust3D's canvas units: x right, y down, z (the side view's
// horizontal) — world X = x - originX, Y = originY - y, Z = originZ - z.

import { readDs3, writeDs3 } from '../ds3.ts';
import {
  type Attrs,
  type Snapshot,
  cloneSnapshot,
  emptySnapshot,
  formatNumber,
  isTrue,
  newId,
  parseSnapshotXml,
  serializeSnapshotXml,
  splitIds,
} from './snapshot.ts';

export const MIN_RADIUS = 0.001; // MeshGenerator::m_minimalRadius

export interface SkeletonNode {
  id: string;
  partId: string;
  x: number;
  y: number;
  z: number;
  radius: number;
}

export interface Asset {
  name: string;
  type: 'model' | 'asset';
  data: Uint8Array;
}

const HISTORY_LIMIT = 200;
const REFERENCE_IMAGE = 'canvas.png';
const assetId = (name: string) => /^(?:images|models)\/(\{[^}]+\})\./.exec(name)?.[1];

/** content: the snapshot changed; state: undo/redo/saved state; reference: the reference image; assets: an image or model was added. */
export type ChangeKind = 'content' | 'state' | 'reference' | 'assets';

/**
 * The desktop's X, Y, Z and radius locks: while one is on, moving nodes (or the origin)
 * leaves that coordinate alone, or resizing does nothing. Editor state, not saved.
 */
export const editLocks = { x: false, y: false, z: false, radius: false };

export class EditorDocument {
  snapshot: Snapshot;
  /** Everything in the .ds3 besides model.xml (images, imported models, canvas.png). */
  assets: Asset[];
  /** Asset names added since loading. */
  private addedAssets = new Set<string>();
  name: string;

  // History entries carry the id of the state they hold, so undoing back to the saved
  // state reads as unmodified.
  private undoStack: { snapshot: Snapshot; state: number }[] = [];
  private redoStack: { snapshot: Snapshot; state: number }[] = [];
  private state = 0;
  private savedState = 0;
  private nextState = 1;
  private gestureBase?: Snapshot;
  private gestureVersion = 0;
  private version = 0;
  /** content: the model changed (regenerate); state: only undo/redo/saved state did. */
  private listeners = new Set<(kind: ChangeKind) => void>();
  private index?: { version: number; edgesByNode: Map<string, string[]>; componentByPart: Map<string, string>; parentOf: Map<string, string> };

  constructor(snapshot: Snapshot = emptySnapshot(), assets: Asset[] = [], name = 'untitled.ds3') {
    this.snapshot = snapshot;
    this.assets = assets;
    this.name = name;
    if (this.snapshot.rootComponent.children === undefined) this.snapshot.rootComponent.children = '';
  }

  static fromDs3(bytes: Uint8Array, name: string): EditorDocument {
    const ds3 = readDs3(bytes);
    const assets = ds3.items
      .filter((item) => item.name !== 'model.xml')
      .map((item) => ({ name: item.name, type: item.type as Asset['type'], data: ds3.get(item.name)!.slice() }));
    return new EditorDocument(parseSnapshotXml(ds3.modelXml), assets, name);
  }

  toDs3(): Uint8Array {
    const model = new TextEncoder().encode(serializeSnapshotXml(this.snapshot));
    this.savedState = this.state;
    this.emit('state');
    // files added in this session that nothing uses (an undone pick) stay out
    const used = this.usedAssetIds();
    const kept = this.assets.filter((a) => !this.addedAssets.has(a.name) || used.has(assetId(a.name) ?? ''));
    return writeDs3([{ name: 'model.xml', type: 'model', data: model }, ...kept]);
  }

  get modified(): boolean {
    return this.state !== this.savedState;
  }

  // -------------------------------------------------------------------------------
  // Change notification and history

  onChange(listener: (kind: ChangeKind) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(kind: ChangeKind = 'content') {
    for (const listener of this.listeners) listener(kind);
  }

  private touch() {
    this.version++;
    this.index = undefined;
  }

  /** One undoable edit. */
  edit(fn: () => void) {
    if (this.gestureBase) {
      // inside a gesture: part of it
      fn();
      this.emit();
      return;
    }
    const before = cloneSnapshot(this.snapshot);
    const version = this.version;
    fn();
    if (this.version !== version) {
      this.pushUndo(before);
      this.emit();
    }
  }

  /** Replaces the whole model (an agent's rebuild) as one undo step. */
  replaceSnapshot(next: Snapshot) {
    this.endGesture();
    this.edit(() => {
      this.snapshot = next;
      if (this.snapshot.rootComponent.children === undefined) this.snapshot.rootComponent.children = '';
      this.touch();
    });
  }

  /** Start a continuous edit (a drag): its updates become one undo step at endGesture(). */
  beginGesture() {
    if (this.gestureBase) return;
    this.gestureBase = cloneSnapshot(this.snapshot);
    this.gestureVersion = this.version;
  }

  endGesture() {
    if (!this.gestureBase) return;
    const changed = this.version !== this.gestureVersion;
    if (changed) this.pushUndo(this.gestureBase);
    this.gestureBase = undefined;
    if (changed) this.emit('state');
  }

  get inGesture(): boolean {
    return !!this.gestureBase;
  }

  private pushUndo(snapshot: Snapshot) {
    this.undoStack.push({ snapshot, state: this.state });
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
    this.state = this.nextState++;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    this.endGesture();
    const entry = this.undoStack.pop();
    if (!entry) return;
    this.redoStack.push({ snapshot: this.snapshot, state: this.state });
    this.snapshot = entry.snapshot;
    this.state = entry.state;
    this.touch();
    this.emit();
  }

  redo() {
    const entry = this.redoStack.pop();
    if (!entry) return;
    this.undoStack.push({ snapshot: this.snapshot, state: this.state });
    this.snapshot = entry.snapshot;
    this.state = entry.state;
    this.touch();
    this.emit();
  }

  // -------------------------------------------------------------------------------
  // Reading

  private getIndex() {
    if (this.index?.version === this.version) return this.index;
    const edgesByNode = new Map<string, string[]>();
    for (const [id, edge] of this.snapshot.edges) {
      for (const nodeId of [edge.from, edge.to]) {
        if (!nodeId) continue;
        let list = edgesByNode.get(nodeId);
        if (!list) edgesByNode.set(nodeId, (list = []));
        list.push(id);
      }
    }
    const componentByPart = new Map<string, string>();
    const parentOf = new Map<string, string>();
    for (const [id, component] of this.snapshot.components) {
      if (component.linkDataType === 'partId' && component.linkData) componentByPart.set(component.linkData, id);
      for (const child of splitIds(component.children)) parentOf.set(child, id);
    }
    for (const child of splitIds(this.snapshot.rootComponent.children)) parentOf.set(child, '');
    this.index = { version: this.version, edgesByNode, componentByPart, parentOf };
    return this.index;
  }

  node(id: string): SkeletonNode | undefined {
    const n = this.snapshot.nodes.get(id);
    if (!n) return undefined;
    return { id, partId: n.partId, x: Number(n.x), y: Number(n.y), z: Number(n.z), radius: Number(n.radius) };
  }

  nodes(): SkeletonNode[] {
    return [...this.snapshot.nodes.keys()].map((id) => this.node(id)!);
  }

  edgesOf(nodeId: string): string[] {
    return this.getIndex().edgesByNode.get(nodeId) ?? [];
  }

  neighborOf(edgeId: string, nodeId: string): string | undefined {
    const edge = this.snapshot.edges.get(edgeId);
    if (!edge) return undefined;
    return edge.from === nodeId ? edge.to : edge.to === nodeId ? edge.from : undefined;
  }

  findEdge(a: string, b: string): string | undefined {
    return this.edgesOf(a).find((id) => this.neighborOf(id, a) === b);
  }

  componentOfPart(partId: string): string | undefined {
    return this.getIndex().componentByPart.get(partId);
  }

  /** The parent component's id, '' for the root, undefined when not in the tree. */
  parentOfComponent(componentId: string): string | undefined {
    return this.getIndex().parentOf.get(componentId);
  }

  part(partId: string): Attrs | undefined {
    return this.snapshot.parts.get(partId);
  }

  isPartLocked(partId: string): boolean {
    return isTrue(this.snapshot.parts.get(partId)?.locked);
  }

  isPartVisible(partId: string): boolean {
    const part = this.snapshot.parts.get(partId);
    return !part || part.visible !== 'false';
  }

  /** A component's children in order ('' for the root). */
  childrenOf(componentId: string): string[] {
    const parent = componentId ? this.snapshot.components.get(componentId) : this.snapshot.rootComponent;
    return splitIds(parent?.children).filter((id) => this.snapshot.components.has(id));
  }

  /** A group: a component that is not a part's. */
  isGroup(componentId: string): boolean {
    const component = this.snapshot.components.get(componentId);
    return !!component && component.linkDataType !== 'partId';
  }

  /** Parts in component tree order (the order the desktop lists them). */
  partsInTreeOrder(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const walk = (ids: string[]) => {
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const component = this.snapshot.components.get(id);
        if (!component) continue;
        if (component.linkDataType === 'partId' && component.linkData && this.snapshot.parts.has(component.linkData)) out.push(component.linkData);
        walk(splitIds(component.children));
      }
    };
    walk(splitIds(this.snapshot.rootComponent.children));
    for (const id of this.snapshot.parts.keys()) if (!out.includes(id)) out.push(id);
    return out;
  }

  get origin(): { x: number; y: number; z: number } | undefined {
    const c = this.snapshot.canvas;
    if (c.originX === undefined || c.originY === undefined || c.originZ === undefined) return undefined;
    return { x: Number(c.originX), y: Number(c.originY), z: Number(c.originZ) };
  }

  // -------------------------------------------------------------------------------
  // Skeleton edits (call inside edit() or a gesture)
  // Moves and radius changes respect editLocks (the desktop's X/Y/Z and radius locks).

  setOrigin(origin: { x: number; y: number; z: number }) {
    const c = this.snapshot.canvas;
    const current = this.origin;
    const keep = (axis: 'x' | 'y' | 'z') => !!current && editLocks[axis];
    if (!keep('x')) c.originX = formatNumber(origin.x);
    if (!keep('y')) c.originY = formatNumber(origin.y);
    if (!keep('z')) c.originZ = formatNumber(origin.z);
    this.touch();
  }

  /** Adds a node; from another node it joins that node's part. Returns its id. */
  addNode(at: { x: number; y: number; z: number; radius: number }, fromNodeId?: string): string | undefined {
    const s = this.snapshot;
    let partId: string;
    const from = fromNodeId ? s.nodes.get(fromNodeId) : undefined;
    if (fromNodeId) {
      if (!from || this.isPartLocked(from.partId)) return undefined;
      partId = from.partId;
    } else {
      partId = this.createPart();
      this.createComponent(partId); // the core only builds parts in the component tree
    }
    if (!this.origin) this.setOrigin(at); // the desktop settles the origin on the first nodes
    const id = newId();
    s.nodes.set(id, {
      id,
      partId,
      radius: formatNumber(Math.max(MIN_RADIUS, at.radius)),
      x: formatNumber(at.x),
      y: formatNumber(at.y),
      z: formatNumber(at.z),
    });
    if (fromNodeId) {
      // Keep chains pointing one way: if the from node starts its first edge, the new
      // edge points into it (Document::createNode).
      const first = this.edgesOf(fromNodeId)[0];
      const reverse = first !== undefined && s.edges.get(first)?.from === fromNodeId;
      this.createEdge(partId, reverse ? id : fromNodeId, reverse ? fromNodeId : id);
    }
    this.touch();
    return id;
  }

  /** Connects two nodes; joining two parts merges the second into the first. */
  addEdge(fromNodeId: string, toNodeId: string): boolean {
    const s = this.snapshot;
    const from = s.nodes.get(fromNodeId);
    const to = s.nodes.get(toNodeId);
    if (!from || !to || fromNodeId === toNodeId || this.findEdge(fromNodeId, toNodeId)) return false;
    if (this.isPartLocked(from.partId) || this.isPartLocked(to.partId)) return false;
    const first = this.edgesOf(fromNodeId)[0];
    const fromReverse = first !== undefined && s.edges.get(first)?.from === fromNodeId;
    if (from.partId !== to.partId) this.mergePart(to.partId, from.partId, toNodeId, fromReverse);
    this.createEdge(from.partId, fromReverse ? toNodeId : fromNodeId, fromReverse ? fromNodeId : toNodeId);
    this.touch();
    return true;
  }

  moveNodes(ids: Iterable<string>, by: { x?: number; y?: number; z?: number }) {
    for (const id of ids) {
      const n = this.snapshot.nodes.get(id);
      if (!n || this.isPartLocked(n.partId)) continue;
      if (by.x && !editLocks.x) n.x = formatNumber(Number(n.x) + by.x);
      if (by.y && !editLocks.y) n.y = formatNumber(Number(n.y) + by.y);
      if (by.z && !editLocks.z) n.z = formatNumber(Number(n.z) + by.z);
    }
    this.touch();
  }

  setNodePositions(positions: Iterable<[string, { x?: number; y?: number; z?: number }]>) {
    for (const [id, p] of positions) {
      const n = this.snapshot.nodes.get(id);
      if (!n || this.isPartLocked(n.partId)) continue;
      if (p.x !== undefined && !editLocks.x) n.x = formatNumber(p.x);
      if (p.y !== undefined && !editLocks.y) n.y = formatNumber(p.y);
      if (p.z !== undefined && !editLocks.z) n.z = formatNumber(p.z);
    }
    this.touch();
  }

  addRadius(ids: Iterable<string>, delta: number) {
    if (editLocks.radius) return;
    for (const id of ids) {
      const n = this.snapshot.nodes.get(id);
      if (!n || this.isPartLocked(n.partId)) continue;
      n.radius = formatNumber(Math.max(MIN_RADIUS, Number(n.radius) + delta));
    }
    this.touch();
  }

  setRadius(ids: Iterable<string>, radius: number) {
    if (editLocks.radius) return;
    for (const id of ids) {
      const n = this.snapshot.nodes.get(id);
      if (!n || this.isPartLocked(n.partId)) continue;
      n.radius = formatNumber(Math.max(MIN_RADIUS, radius));
    }
    this.touch();
  }

  /** Removes nodes (with their edges) and edges; splits parts they disconnect. */
  remove({ nodes = [], edges = [] }: { nodes?: Iterable<string>; edges?: Iterable<string> }) {
    const s = this.snapshot;
    const affected = new Set<string>();
    for (const id of edges) {
      const edge = s.edges.get(id);
      if (!edge || this.isPartLocked(edge.partId)) continue;
      affected.add(edge.partId);
      s.edges.delete(id);
    }
    for (const id of nodes) {
      const node = s.nodes.get(id);
      if (!node || this.isPartLocked(node.partId)) continue;
      affected.add(node.partId);
      s.nodes.delete(id);
    }
    // Edges left hanging by removed nodes.
    for (const [id, edge] of s.edges) if (!s.nodes.has(edge.from) || !s.nodes.has(edge.to)) s.edges.delete(id);
    this.touch();
    for (const partId of affected) this.resplitPart(partId);
    this.touch();
  }

  setPartAttributes(partIds: Iterable<string>, attrs: Record<string, string | undefined>) {
    for (const id of partIds) {
      const part = this.snapshot.parts.get(id);
      if (!part) continue;
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined) delete part[k];
        else part[k] = v;
      }
    }
    this.touch();
  }

  /**
   * Adds an image (images/<id>.png) or imported model (models/<id>.glb) and returns its id,
   * for a component's colorImageId or a part's importedModelId. Not an undo step: an
   * asset nothing refers to is left out when saving.
   */
  addAsset(kind: 'image' | 'model', data: Uint8Array): string {
    const id = newId();
    const name = kind === 'image' ? `images/${id}.png` : `models/${id}.glb`;
    this.assets.push({ name, type: 'asset', data });
    this.addedAssets.add(name);
    this.emit('assets');
    return id;
  }

  /** Adds assets made elsewhere (a compiled spec's images/<id>.png, models/<id>.glb). Not an undo step. */
  addAssets(assets: { name: string; data: Uint8Array }[]) {
    if (!assets.length) return;
    for (const { name, data } of assets) {
      if (this.assets.some((a) => a.name === name)) continue;
      this.assets.push({ name, type: 'asset', data });
      this.addedAssets.add(name);
    }
    this.emit('assets');
  }

  private usedAssetIds(): Set<string> {
    const used = new Set<string>();
    for (const c of this.snapshot.components.values()) if (c.colorImageId) used.add(c.colorImageId);
    for (const p of this.snapshot.parts.values()) if (p.importedModelId) used.add(p.importedModelId);
    return used;
  }

  /** The turnaround (reference) image, as the desktop saves it (canvas.png: a PNG, or a JPEG). */
  get referenceImage(): Uint8Array | undefined {
    return this.assets.find((a) => a.name === REFERENCE_IMAGE)?.data;
  }

  /**
   * Sets (PNG or JPEG bytes) or removes the reference image. Not an undo step (as on the
   * desktop), but the document is modified.
   */
  setReferenceImage(png: Uint8Array | undefined) {
    this.assets = this.assets.filter((a) => a.name !== REFERENCE_IMAGE);
    if (png) this.assets.push({ name: REFERENCE_IMAGE, type: 'asset', data: png });
    this.savedState = -1; // nothing in the history leads back to the saved file
    this.emit('reference');
  }

  /** Canvas settings (rigType, headHasEyelids, textureSize, ...); undefined removes. */
  setCanvasAttributes(attrs: Record<string, string | undefined>) {
    assign(this.snapshot.canvas, attrs);
    this.touch();
  }

  setEdgeAttributes(edgeIds: Iterable<string>, attrs: Record<string, string | undefined>) {
    for (const id of edgeIds) {
      const edge = this.snapshot.edges.get(id);
      if (edge) assign(edge, attrs);
    }
    this.touch();
  }

  /** Adds an animation (the desktop starts one with its type's defaults unset). Returns its id. */
  addAnimation(type: string, name: string, attrs: Record<string, string> = {}): string {
    const id = newId();
    this.snapshot.animations.set(id, { ...attrs, id, name, type });
    this.touch();
    return id;
  }

  setAnimationAttributes(id: string, attrs: Record<string, string | undefined>) {
    const animation = this.snapshot.animations.get(id);
    if (!animation) return;
    assign(animation, attrs);
    animation.id = id;
    this.touch();
  }

  removeAnimation(id: string) {
    if (this.snapshot.animations.delete(id)) this.touch();
  }

  /**
   * Puts components into a new group, in the first one's place (Document::groupComponents).
   * Returns the group's id.
   */
  groupComponents(componentIds: string[]): string | undefined {
    const ids = componentIds.filter((id) => this.snapshot.components.has(id));
    if (!ids.length) return undefined;
    const parentId = this.parentOfComponent(ids[0]) ?? '';
    const groupId = newId();
    const groups = [...this.snapshot.components.keys()].filter((id) => this.isGroup(id)).length;
    // in the first one's place; the rest leave theirs
    const parent = this.componentRecord(parentId);
    parent.children = splitIds(parent.children).map((id) => (id === ids[0] ? groupId : id)).join(',');
    for (const id of ids.slice(1)) this.detachComponent(id);
    this.snapshot.components.set(groupId, {
      id: groupId,
      name: `Group ${groups + 1}`,
      expanded: 'true',
      combineMode: 'Normal',
      children: ids.join(','),
    });
    this.touch();
    return groupId;
  }

  /** Replaces a group with its children (Document::ungroupComponent). */
  ungroupComponent(groupId: string) {
    if (!this.isGroup(groupId)) return;
    this.removeComponent(groupId);
  }

  /** Moves a component among its siblings: -1 up, +1 down. */
  moveComponentBy(componentId: string, delta: number) {
    const parent = this.componentRecord(this.parentOfComponent(componentId) ?? '');
    const siblings = splitIds(parent.children);
    const at = siblings.indexOf(componentId);
    const to = Math.max(0, Math.min(siblings.length - 1, at + delta));
    if (at < 0 || to === at) return;
    siblings.splice(at, 1);
    siblings.splice(to, 0, componentId);
    parent.children = siblings.join(',');
    this.touch();
  }

  /** Moves a component into a group (at its end) or, with '', to the root; `after` places it after a sibling. */
  moveComponentTo(componentId: string, parentId: string, after?: string) {
    if (!this.snapshot.components.has(componentId) || parentId === componentId) return;
    // not into its own subtree
    // (bounded: a malformed file's parents may form a cycle)
    const ancestors = new Set<string>();
    for (let p: string | undefined = parentId; p && !ancestors.has(p); p = this.parentOfComponent(p)) {
      if (p === componentId) return;
      ancestors.add(p);
    }
    this.detachComponent(componentId);
    const parent = this.componentRecord(parentId);
    const children = splitIds(parent.children);
    const at = after ? children.indexOf(after) : -1;
    if (at >= 0) children.splice(at + 1, 0, componentId);
    else children.push(componentId);
    parent.children = children.join(',');
    this.touch();
  }

  /** Whether `componentId` is `ancestorId` or inside it. */
  isWithin(componentId: string, ancestorId: string): boolean {
    // (bounded: a malformed file's parents may form a cycle)
    const seen = new Set<string>();
    for (let p: string | undefined = componentId; p && !seen.has(p); p = this.parentOfComponent(p)) {
      if (p === ancestorId) return true;
      seen.add(p);
    }
    return false;
  }

  /**
   * Moves components, in the order given, into a group ('' for the root), before one of
   * its children (at its end when `before` is undefined). One inside another that moves
   * goes with it; a group never goes into itself.
   */
  moveComponents(componentIds: string[], parentId: string, before?: string) {
    let ids = componentIds.filter((id) => this.snapshot.components.has(id));
    ids = ids.filter((id) => !ids.some((other) => other !== id && this.isWithin(id, other)));
    if (!ids.length || ids.some((id) => this.isWithin(parentId, id))) return;
    // the first child staying put from `before` on is where they go
    const siblings = this.childrenOf(parentId);
    let at = before ? siblings.indexOf(before) : -1;
    while (at >= 0 && at < siblings.length && ids.includes(siblings[at])) at++;
    const anchor = at >= 0 && at < siblings.length ? siblings[at] : undefined;
    for (const id of ids) this.detachComponent(id);
    const parent = this.componentRecord(parentId);
    const children = splitIds(parent.children);
    const to = anchor ? children.indexOf(anchor) : -1;
    children.splice(to >= 0 ? to : children.length, 0, ...ids);
    parent.children = children.join(',');
    this.touch();
  }

  private componentRecord(componentId: string): Attrs {
    return (componentId && this.snapshot.components.get(componentId)) || this.snapshot.rootComponent;
  }

  /** Takes a component out of its parent's children (it stays in the map). */
  private detachComponent(componentId: string) {
    const parentId = this.parentOfComponent(componentId);
    if (parentId === undefined) return;
    const parent = this.componentRecord(parentId);
    parent.children = splitIds(parent.children).filter((id) => id !== componentId).join(',');
    this.touch();
  }

  setComponentAttributes(componentIds: Iterable<string>, attrs: Record<string, string | undefined>) {
    for (const id of componentIds) {
      const component = this.snapshot.components.get(id);
      if (!component) continue;
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined) delete component[k];
        else component[k] = v;
      }
    }
    this.touch();
  }

  // -------------------------------------------------------------------------------
  // Internals

  private createPart(copyFrom?: Attrs): string {
    const id = newId();
    const part: Attrs = copyFrom
      ? { ...copyFrom, id }
      : {
          id,
          chamfered: 'false',
          disabled: 'false',
          locked: 'false',
          rounded: 'false',
          subdived: 'false',
          visible: 'true',
          xMirrored: 'false',
        };
    for (const key of Object.keys(part)) if (key.startsWith('__')) delete part[key];
    this.snapshot.parts.set(id, part);
    this.touch();
    return id;
  }

  /** A component for the part, inserted after `after` in its parent, or appended to `parentId`. */
  private createComponent(partId: string, options: { copyFrom?: Attrs; parentId?: string; after?: string } = {}): string {
    const id = newId();
    const component: Attrs = options.copyFrom
      ? { ...options.copyFrom }
      : { combineMode: 'Normal', expanded: 'true' };
    for (const key of Object.keys(component)) if (key.startsWith('__')) delete component[key];
    Object.assign(component, { id, linkData: partId, linkDataType: 'partId', children: '' });
    this.snapshot.components.set(id, component);
    const parentId = options.after !== undefined ? this.parentOfComponent(options.after) ?? '' : options.parentId ?? '';
    const parent = parentId ? this.snapshot.components.get(parentId)! : this.snapshot.rootComponent;
    const children = splitIds(parent.children);
    const at = options.after !== undefined ? children.indexOf(options.after) : -1;
    if (at >= 0) children.splice(at + 1, 0, id);
    else children.push(id);
    parent.children = children.join(',');
    this.touch();
    return id;
  }

  private removeComponent(componentId: string) {
    const parentId = this.parentOfComponent(componentId);
    const parent = parentId ? this.snapshot.components.get(parentId) : parentId === '' ? this.snapshot.rootComponent : undefined;
    const component = this.snapshot.components.get(componentId);
    if (parent) {
      // A component can hold others (a group); they move up to its place.
      const siblings = splitIds(parent.children);
      const at = siblings.indexOf(componentId);
      const kids = component ? splitIds(component.children) : [];
      if (at >= 0) siblings.splice(at, 1, ...kids);
      else siblings.push(...kids);
      parent.children = siblings.join(',');
    }
    this.snapshot.components.delete(componentId);
    this.touch();
  }

  private createEdge(partId: string, from: string, to: string): string {
    const id = newId();
    this.snapshot.edges.set(id, { id, from, partId, to });
    this.touch();
    return id;
  }

  /** Moves every node and edge of `sourcePartId` into `targetPartId` and drops the source part. */
  private mergePart(sourcePartId: string, targetPartId: string, startNodeId: string, reverse: boolean) {
    const s = this.snapshot;
    // Walk the source chain from the joined node and orient its edges along the walk,
    // so the merged part reads in one direction (Document::addEdge).
    const order = this.connectedFrom(startNodeId);
    const links = new Set<string>();
    for (let j = 1; j < order.length; j++) links.add(reverse ? `${order[j]}>${order[j - 1]}` : `${order[j - 1]}>${order[j]}`);
    for (const [, node] of s.nodes) if (node.partId === sourcePartId) node.partId = targetPartId;
    for (const [, edge] of s.edges) {
      if (edge.partId !== sourcePartId) continue;
      edge.partId = targetPartId;
      if (!links.has(`${edge.from}>${edge.to}`) && links.has(`${edge.to}>${edge.from}`)) [edge.from, edge.to] = [edge.to, edge.from];
    }
    const componentId = this.componentOfPart(sourcePartId);
    s.parts.delete(sourcePartId);
    if (componentId) this.removeComponent(componentId);
    this.relinkCutFace(sourcePartId, targetPartId);
    this.touch();
  }

  /** Nodes reachable from a node, depth first. */
  private connectedFrom(startId: string, visited = new Set<string>()): string[] {
    const order: string[] = [];
    const stack = [startId];
    while (stack.length) {
      const id = stack.pop()!;
      if (visited.has(id) || !this.snapshot.nodes.has(id)) continue;
      visited.add(id);
      order.push(id);
      for (const edgeId of [...this.edgesOf(id)].reverse()) {
        const next = this.neighborOf(edgeId, id);
        if (next && !visited.has(next)) stack.push(next);
      }
    }
    return order;
  }

  /** After removals: drop an emptied part, or split a disconnected one. */
  private resplitPart(partId: string) {
    const s = this.snapshot;
    const part = s.parts.get(partId);
    if (!part) return;
    const nodeIds = [...s.nodes.values()].filter((n) => n.partId === partId).map((n) => n.id);
    const componentId = this.componentOfPart(partId);
    if (!nodeIds.length) {
      s.parts.delete(partId);
      if (componentId) this.removeComponent(componentId);
      this.touch();
      return;
    }
    const visited = new Set<string>();
    const groups: string[][] = [];
    for (const id of nodeIds) if (!visited.has(id)) groups.push(this.connectedFrom(id, visited));
    if (groups.length < 2) return;
    groups.sort((a, b) => b.length - a.length);
    const component = componentId ? s.components.get(componentId) : undefined;
    let after = componentId;
    for (const group of groups.slice(1)) {
      const newPartId = this.createPart(part);
      const members = new Set(group);
      for (const id of group) s.nodes.get(id)!.partId = newPartId;
      for (const [, edge] of s.edges) if (members.has(edge.from)) edge.partId = newPartId;
      const copy = component ? { ...component } : undefined;
      if (copy) delete copy.children; // child groups stay with the original
      after = this.createComponent(newPartId, { copyFrom: copy, after });
    }
    this.touch();
  }

  /** Cut faces can point at a part; follow it when that part is replaced. */
  private relinkCutFace(oldPartId: string, newPartId: string) {
    for (const [, part] of this.snapshot.parts) if (part.cutFace === oldPartId) part.cutFace = newPartId;
    for (const [, node] of this.snapshot.nodes) if (node.cutFace === oldPartId) node.cutFace = newPartId;
  }
}

function assign(target: Record<string, string>, attrs: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) delete target[k];
    else target[k] = v;
  }
}

// The skeleton editor: Dust3D's 2D canvas. Every node appears twice, in the front
// profile at (x, y) and in the side profile at (z, y); both share one plane, in
// canvas units (y down). Edits go through EditorDocument.
//
// Select mode: click / shift-click / drag a box to select; drag to move (in the
// profile you grabbed: front moves x/y, side moves z/y); wheel over a node or the
// selection changes radius. Add mode: click to place a node; with a node selected the
// new one extends from it; click an existing node to connect and finish.
// Anywhere: wheel over empty space or pinch to zoom, middle-drag / space-drag to pan.

import type { EditorDocument, SkeletonNode } from '../document/document.ts';
import { isTrue } from '../document/snapshot.ts';

export type EditMode = 'select' | 'add';
/** mirror: the front profile of an x-mirrored part's copy, reflected across the origin. */
type Profile = 'front' | 'side' | 'mirror';

interface Hit {
  kind: 'node' | 'edge' | 'origin';
  id: string;
  profile: Profile;
}

interface Point {
  x: number;
  y: number;
}

const FRONT = { stroke: '#ff9b5e', fill: 'rgba(255,155,94,0.10)' };
const SIDE = { stroke: '#62c6ff', fill: 'rgba(98,198,255,0.10)' };
const SELECTED = '#ffe680';

export class SkeletonView {
  readonly canvas = document.createElement('canvas');
  mode: EditMode = 'select';
  readonly selectedNodes = new Set<string>();
  readonly selectedEdges = new Set<string>();
  onSelectionChange?: () => void;
  onModeChange?: (mode: EditMode) => void;

  private ctx: CanvasRenderingContext2D;
  private scale = 300; // css px per canvas unit
  /** The turnaround (reference) image: x 0..width/height, y 0..1 in canvas units, as the desktop. */
  private reference?: ImageBitmap;
  private referenceOpacity = 0.5;
  private tx = 0;
  private ty = 0;
  private width = 0;
  private height = 0;
  private hover?: Hit;
  private pointer?: Point; // css px
  private cursorRadius = 0.05; // add mode, canvas units
  private frame = 0;
  private spaceDown = false;
  private drag?:
    | { type: 'pan'; start: Point; tx: number; ty: number }
    | { type: 'move'; start: Point; profile: Profile; origins: Map<string, SkeletonNode>; moved: boolean }
    | { type: 'origin'; start: Point; profile: Profile; origin: { x: number; y: number; z: number } }
    | { type: 'box'; start: Point; additive: boolean };
  private wheelTimer = 0;
  private container: HTMLElement;
  private doc: EditorDocument;

  constructor(container: HTMLElement, doc: EditorDocument) {
    this.container = container;
    this.doc = doc;
    this.ctx = this.canvas.getContext('2d')!;
    this.canvas.className = 'skeleton-canvas';
    this.canvas.tabIndex = 0;
    container.appendChild(this.canvas);
    new ResizeObserver(() => this.resize()).observe(container);
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointerleave', () => {
      this.pointer = undefined;
      this.hover = undefined;
      this.requestDraw();
    });
    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !isTyping(e)) {
        this.spaceDown = true;
        this.updateCursor();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = false;
        this.updateCursor();
      }
    });
    this.resize();
  }

  setDocument(doc: EditorDocument) {
    this.doc = doc;
    this.selectedNodes.clear();
    this.selectedEdges.clear();
    this.hover = undefined;
    this.drag = undefined;
    this.fit();
    this.onSelectionChange?.();
  }

  /** The document changed (any edit, undo, redo). */
  documentChanged() {
    let pruned = false;
    for (const id of this.selectedNodes) if (!this.doc.snapshot.nodes.has(id)) pruned = this.selectedNodes.delete(id) || pruned;
    for (const id of this.selectedEdges) if (!this.doc.snapshot.edges.has(id)) pruned = this.selectedEdges.delete(id) || pruned;
    if (pruned) this.onSelectionChange?.();
    this.requestDraw();
  }

  setMode(mode: EditMode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.onModeChange?.(mode);
    this.updateCursor();
    this.requestDraw();
  }

  // -------------------------------------------------------------------------------
  // Selection

  select(nodes: Iterable<string>, edges: Iterable<string> = [], additive = false) {
    if (!additive) {
      this.selectedNodes.clear();
      this.selectedEdges.clear();
    }
    for (const id of nodes) this.selectedNodes.add(id);
    for (const id of edges) this.selectedEdges.add(id);
    this.onSelectionChange?.();
    this.requestDraw();
  }

  selectAll() {
    this.select(this.visibleNodes().map((n) => n.id));
  }

  /** Nodes acted on: selected nodes plus the ends of selected edges. */
  selectionNodeIds(): string[] {
    const ids = new Set(this.selectedNodes);
    for (const id of this.selectedEdges) {
      const edge = this.doc.snapshot.edges.get(id);
      if (edge) ids.add(edge.from).add(edge.to);
    }
    return [...ids];
  }

  selectedPartIds(): string[] {
    const parts = new Set<string>();
    for (const id of this.selectionNodeIds()) {
      const node = this.doc.snapshot.nodes.get(id);
      if (node) parts.add(node.partId);
    }
    return [...parts];
  }

  deleteSelection() {
    if (!this.selectedNodes.size && !this.selectedEdges.size) return;
    const nodes = [...this.selectedNodes];
    const edges = [...this.selectedEdges];
    this.doc.edit(() => this.doc.remove({ nodes, edges }));
  }

  nudgeSelection(dxPx: number, dyPx: number, profile: Profile = 'front') {
    const ids = this.selectionNodeIds();
    if (!ids.length) return;
    const dx = dxPx / this.scale;
    const dy = dyPx / this.scale;
    this.doc.edit(() => this.doc.moveNodes(ids, profile === 'front' ? { x: dx, y: dy } : { z: dx, y: dy }));
  }

  scaleSelectionRadius(factor: number) {
    const ids = this.selectionNodeIds();
    if (!ids.length) return;
    this.doc.edit(() => {
      for (const id of ids) {
        const n = this.doc.node(id);
        if (n) this.doc.setRadius([id], n.radius * factor);
      }
    });
  }

  // -------------------------------------------------------------------------------
  // View

  /** The reference image drawn behind the skeleton (undefined: none). */
  setReference(image: ImageBitmap | undefined) {
    this.reference = image;
    this.requestDraw();
  }

  set referenceAlpha(opacity: number) {
    this.referenceOpacity = opacity;
    this.requestDraw();
  }

  fit() {
    const nodes = this.visibleNodes();
    const origin = this.doc.origin;
    if (!nodes.length && !origin && this.reference) {
      this.frameRect({ x: 0, y: 0 }, { x: this.reference.width / this.reference.height, y: 1 });
      return;
    }
    if (!nodes.length && !origin) {
      // Empty document: unit-high canvas, front on the left half, side on the right.
      this.frameRect({ x: 0, y: 0 }, { x: 2, y: 1 });
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const grow = (x: number, y: number, r = 0) => {
      minX = Math.min(minX, x - r);
      maxX = Math.max(maxX, x + r);
      minY = Math.min(minY, y - r);
      maxY = Math.max(maxY, y + r);
    };
    for (const n of nodes) {
      grow(n.x, n.y, n.radius);
      grow(n.z, n.y, n.radius);
      if (isTrue(this.doc.part(n.partId)?.xMirrored)) grow(this.mirrorX(n.x), n.y, n.radius);
    }
    if (origin) {
      grow(origin.x, origin.y);
      grow(origin.z, origin.y);
    }
    if (this.reference) {
      grow(0, 0);
      grow(this.reference.width / this.reference.height, 1);
    }
    const pad = Math.max(maxX - minX, maxY - minY) * 0.08 + 0.02;
    this.frameRect({ x: minX - pad, y: minY - pad }, { x: maxX + pad, y: maxY + pad });
  }

  private frameRect(min: Point, max: Point) {
    if (!this.width || !this.height) return;
    this.scale = Math.min(this.width / (max.x - min.x), this.height / (max.y - min.y));
    this.tx = this.width / 2 - ((min.x + max.x) / 2) * this.scale;
    this.ty = this.height / 2 - ((min.y + max.y) / 2) * this.scale;
    this.requestDraw();
  }

  private zoomAt(p: Point, factor: number) {
    const scale = Math.min(20000, Math.max(20, this.scale * factor));
    const k = scale / this.scale;
    this.tx = p.x - (p.x - this.tx) * k;
    this.ty = p.y - (p.y - this.ty) * k;
    this.scale = scale;
    this.requestDraw();
  }

  private toScreen(x: number, y: number): Point {
    return { x: x * this.scale + this.tx, y: y * this.scale + this.ty };
  }

  private toCanvas(p: Point): Point {
    return { x: (p.x - this.tx) / this.scale, y: (p.y - this.ty) / this.scale };
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    const first = !this.width;
    this.width = w;
    this.height = h;
    const dpr = Math.min(devicePixelRatio, 2);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    if (first) this.fit();
    // Resizing clears the canvas: draw again now (a resize observer runs before the
    // page is painted), not on the next frame, or a blank frame flickers through.
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.draw();
  }

  // -------------------------------------------------------------------------------
  // Hit testing

  private visibleNodes(): SkeletonNode[] {
    return this.doc.nodes().filter((n) => this.doc.isPartVisible(n.partId));
  }

  private profilePos(n: { x: number; y: number; z: number }, profile: Profile): Point {
    if (profile === 'mirror') return this.toScreen(this.mirrorX(n.x), n.y);
    return this.toScreen(profile === 'front' ? n.x : n.z, n.y);
  }

  /** The mesh generator mirrors x about the origin (the main profile's middle). */
  private mirrorX(x: number): number {
    return 2 * (this.doc.origin?.x ?? 0) - x;
  }

  /** The profiles a part's nodes show in: its mirrored copy too, when it is x-mirrored. */
  private profilesOf(partId: string): Profile[] {
    return isTrue(this.doc.part(partId)?.xMirrored) ? ['front', 'side', 'mirror'] : ['front', 'side'];
  }

  private hitTest(p: Point): Hit | undefined {
    // Origin markers first (select mode only): small targets drawn on top.
    const origin = this.doc.origin;
    if (origin && this.mode === 'select') {
      for (const profile of ['front', 'side'] as Profile[]) {
        const o = this.profilePos(origin, profile);
        if (Math.hypot(p.x - o.x, p.y - o.y) < 8) return { kind: 'origin', id: 'origin', profile };
      }
    }
    let best: Hit | undefined;
    let bestDistance = Infinity;
    for (const n of this.visibleNodes()) {
      if (this.doc.isPartLocked(n.partId)) continue;
      const r = Math.max(6, n.radius * this.scale);
      for (const profile of this.profilesOf(n.partId)) {
        const c = this.profilePos(n, profile);
        const d = Math.hypot(p.x - c.x, p.y - c.y);
        // prefer the node whose centre is nearest, among those under the pointer
        if (d <= r && d < bestDistance) {
          bestDistance = d;
          best = { kind: 'node', id: n.id, profile };
        }
      }
    }
    if (best) return best;
    for (const [id, edge] of this.doc.snapshot.edges) {
      if (!this.doc.isPartVisible(edge.partId) || this.doc.isPartLocked(edge.partId)) continue;
      const a = this.doc.node(edge.from);
      const b = this.doc.node(edge.to);
      if (!a || !b) continue;
      for (const profile of this.profilesOf(edge.partId)) {
        const d = segmentDistance(p, this.profilePos(a, profile), this.profilePos(b, profile));
        if (d < 5 && d < bestDistance) {
          bestDistance = d;
          best = { kind: 'edge', id, profile };
        }
      }
    }
    return best;
  }

  /** Which profile a point in empty space belongs to: nearer the front or the side origin column. */
  private profileAt(c: Point): Profile {
    const origin = this.doc.origin;
    if (!origin) return 'front';
    return Math.abs(c.x - origin.x) <= Math.abs(c.x - origin.z) ? 'front' : 'side';
  }

  /** The single node new nodes extend from in add mode. */
  private addFrom(): SkeletonNode | undefined {
    if (this.selectedNodes.size !== 1) return undefined;
    const node = this.doc.node([...this.selectedNodes][0]);
    return node && !this.doc.isPartLocked(node.partId) ? node : undefined;
  }

  // -------------------------------------------------------------------------------
  // Input

  private eventPoint(e: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onPointerDown(e: PointerEvent) {
    this.canvas.focus();
    const p = this.eventPoint(e);
    if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
      this.drag = { type: 'pan', start: p, tx: this.tx, ty: this.ty };
      this.canvas.setPointerCapture(e.pointerId);
      this.updateCursor();
      return;
    }
    if (e.button !== 0) return;
    this.canvas.setPointerCapture(e.pointerId);
    const hit = this.hitTest(p);

    if (this.mode === 'add') {
      this.addAt(p, hit);
      return;
    }

    if (hit?.kind === 'origin') {
      this.doc.beginGesture();
      this.drag = { type: 'origin', start: p, profile: hit.profile, origin: this.doc.origin! };
      return;
    }
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (hit) {
      const set = hit.kind === 'node' ? this.selectedNodes : this.selectedEdges;
      if (additive && set.has(hit.id)) {
        set.delete(hit.id);
        this.onSelectionChange?.();
        this.requestDraw();
        return;
      }
      if (!set.has(hit.id)) this.select(hit.kind === 'node' ? [hit.id] : [], hit.kind === 'edge' ? [hit.id] : [], additive);
      const origins = new Map<string, SkeletonNode>();
      for (const id of this.selectionNodeIds()) {
        const n = this.doc.node(id);
        if (n && !this.doc.isPartLocked(n.partId)) origins.set(id, n);
      }
      this.doc.beginGesture();
      this.drag = { type: 'move', start: p, profile: hit.profile, origins, moved: false };
    } else {
      if (!additive && (this.selectedNodes.size || this.selectedEdges.size)) this.select([]);
      this.drag = { type: 'box', start: p, additive };
    }
  }

  private addAt(p: Point, hit: Hit | undefined) {
    const from = this.addFrom();
    // Clicking another node connects to it (same profile, as the desktop does).
    if (hit?.kind === 'node' && from && hit.id !== from.id) {
      this.doc.edit(() => this.doc.addEdge(from.id, hit.id));
      this.select([hit.id]);
      this.setMode('select');
      return;
    }
    if (hit?.kind === 'node' && !from) {
      this.select([hit.id]); // pick a node to extend from
      return;
    }
    const c = this.toCanvas(p);
    const origin = this.doc.origin;
    let at: { x: number; y: number; z: number };
    if (from) {
      // The profile clicked sets two coordinates; the third follows the node extended from.
      at = this.profileAt(c) === 'front' ? { x: c.x, y: c.y, z: from.z } : { x: from.x, y: c.y, z: c.x };
    } else if (origin) {
      at = this.profileAt(c) === 'front' ? { x: c.x, y: c.y, z: origin.z } : { x: origin.x, y: c.y, z: c.x };
    } else {
      // First node of a new document: its side profile goes half a canvas to the right.
      at = { x: c.x, y: c.y, z: c.x + 0.5 };
    }
    let id: string | undefined;
    this.doc.edit(() => {
      id = this.doc.addNode({ ...at, radius: this.cursorRadius }, from?.id);
    });
    if (id) this.select([id]); // keep extending from the new node
  }

  private onPointerMove(e: PointerEvent) {
    const p = this.eventPoint(e);
    this.pointer = p;
    const drag = this.drag;
    if (drag?.type === 'pan') {
      this.tx = drag.tx + p.x - drag.start.x;
      this.ty = drag.ty + p.y - drag.start.y;
      this.requestDraw();
      return;
    }
    if (drag?.type === 'move') {
      let dx = (p.x - drag.start.x) / this.scale;
      let dy = (p.y - drag.start.y) / this.scale;
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0); // axis lock
      if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 3) return;
      drag.moved = true;
      const positions: [string, { x?: number; y?: number; z?: number }][] = [];
      for (const [id, n] of drag.origins)
        positions.push([
          id,
          // the mirrored copy moves the part it mirrors the other way in x
          drag.profile === 'front' ? { x: n.x + dx, y: n.y + dy } : drag.profile === 'mirror' ? { x: n.x - dx, y: n.y + dy } : { z: n.z + dx, y: n.y + dy },
        ]);
      this.doc.edit(() => this.doc.setNodePositions(positions));
      return;
    }
    if (drag?.type === 'origin') {
      const dx = (p.x - drag.start.x) / this.scale;
      const dy = (p.y - drag.start.y) / this.scale;
      const o = drag.origin;
      this.doc.edit(() =>
        this.doc.setOrigin(drag.profile === 'front' ? { x: o.x + dx, y: o.y + dy, z: o.z } : { x: o.x, y: o.y + dy, z: o.z + dx }),
      );
      return;
    }
    if (drag?.type === 'box') {
      this.requestDraw();
      return;
    }
    const hover = this.hitTest(p);
    if (hover?.id !== this.hover?.id || hover?.profile !== this.hover?.profile) {
      this.hover = hover;
      this.updateCursor();
    }
    this.requestDraw();
  }

  private onPointerUp(e: PointerEvent) {
    const drag = this.drag;
    this.drag = undefined;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (drag?.type === 'move' || drag?.type === 'origin') this.doc.endGesture();
    if (drag?.type === 'box') {
      const p = this.eventPoint(e);
      const a = this.toCanvas(drag.start);
      const b = this.toCanvas(p);
      const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
      const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
      if (x1 - x0 > 1e-9 || y1 - y0 > 1e-9) {
        const inside = (x: number, y: number) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
        const ids = this.visibleNodes()
          .filter(
            (n) =>
              !this.doc.isPartLocked(n.partId) &&
              (inside(n.x, n.y) || inside(n.z, n.y) || (isTrue(this.doc.part(n.partId)?.xMirrored) && inside(this.mirrorX(n.x), n.y))),
          )
          .map((n) => n.id);
        this.select(ids, [], drag.additive);
      }
    }
    this.updateCursor();
    this.requestDraw();
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    const p = this.eventPoint(e);
    // Lines (Firefox) vs pixels; trackpads send many small deltas.
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    if (e.ctrlKey || e.metaKey) {
      // pinch-zoom on trackpads arrives as ctrl+wheel
      this.zoomAt(p, Math.exp(-delta * 0.01));
      return;
    }
    const factor = Math.exp(-delta * 0.002);
    if (this.mode === 'add') {
      this.cursorRadius = Math.max(0.002, Math.min(1, this.cursorRadius * factor));
      this.requestDraw();
      return;
    }
    // Over a node outside the selection: that node. Over the selection: all of it.
    const hit = this.hitTest(p);
    let targets: string[] = [];
    if (hit?.kind === 'node' && !this.selectedNodes.has(hit.id)) targets = [hit.id];
    else if (hit && hit.kind !== 'origin') targets = this.selectionNodeIds();
    if (!targets.length) {
      this.zoomAt(p, factor);
      return;
    }
    // Radius: one undo step per burst of wheel events.
    this.doc.beginGesture();
    this.doc.edit(() => {
      for (const id of targets) {
        const n = this.doc.node(id);
        if (n) this.doc.setRadius([id], n.radius * factor);
      }
    });
    clearTimeout(this.wheelTimer);
    this.wheelTimer = window.setTimeout(() => this.doc.endGesture(), 400);
  }

  private updateCursor() {
    const drag = this.drag;
    let cursor = 'default';
    if (drag?.type === 'pan' || this.spaceDown) cursor = drag?.type === 'pan' ? 'grabbing' : 'grab';
    else if (drag?.type === 'move' || drag?.type === 'origin') cursor = 'move';
    else if (this.mode === 'add') cursor = 'crosshair';
    else if (this.hover) cursor = 'pointer';
    this.canvas.style.cursor = cursor;
  }

  // -------------------------------------------------------------------------------
  // Drawing

  requestDraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw() {
    const ctx = this.ctx;
    const dpr = this.canvas.width / this.width || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    this.drawGrid();
    if (this.reference && this.referenceOpacity > 0) {
      const topLeft = this.toScreen(0, 0);
      const bottomRight = this.toScreen(this.reference.width / this.reference.height, 1);
      ctx.save();
      ctx.globalAlpha = this.referenceOpacity;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.reference, topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
      ctx.restore();
    }

    const doc = this.doc;
    const origin = doc.origin;
    const nodes = new Map(this.visibleNodes().map((n) => [n.id, n]));
    const selectedNodeIds = new Set(this.selectionNodeIds());

    // the mirrored copies first, faint, under everything else
    const mirrored = (partId: string) => isTrue(doc.part(partId)?.xMirrored);
    for (const profile of ['mirror', 'side', 'front'] as Profile[]) {
      const palette = profile === 'side' ? SIDE : FRONT;
      const ghost = profile === 'mirror' ? 0.4 : 1;
      if (profile === 'mirror' && !origin) continue;
      // edges
      ctx.lineWidth = 1.5;
      for (const [id, edge] of doc.snapshot.edges) {
        const a = nodes.get(edge.from);
        const b = nodes.get(edge.to);
        if (!a || !b || (profile === 'mirror' && !mirrored(edge.partId))) continue;
        const pa = this.profilePos(a, profile);
        const pb = this.profilePos(b, profile);
        const selected = this.selectedEdges.has(id);
        const hovered = this.hover?.kind === 'edge' && this.hover.id === id;
        ctx.globalAlpha = (doc.isPartLocked(edge.partId) ? 0.35 : 1) * ghost;
        ctx.strokeStyle = selected ? SELECTED : hovered ? '#fff' : palette.stroke;
        ctx.lineWidth = selected || hovered ? 2.5 : 1.5;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }
      // nodes
      for (const n of nodes.values()) {
        if (profile === 'mirror' && !mirrored(n.partId)) continue;
        const c = this.profilePos(n, profile);
        const r = Math.max(2, n.radius * this.scale);
        const selected = selectedNodeIds.has(n.id);
        const hovered = this.hover?.kind === 'node' && this.hover.id === n.id;
        const part = doc.part(n.partId);
        ctx.globalAlpha = (doc.isPartLocked(n.partId) ? 0.35 : isTrue(part?.disabled) ? 0.55 : 1) * ghost;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.fillStyle = selected ? 'rgba(255,230,128,0.22)' : hovered ? 'rgba(255,255,255,0.14)' : palette.fill;
        ctx.fill();
        ctx.lineWidth = selected || hovered ? 2 : 1.25;
        ctx.strokeStyle = selected ? SELECTED : hovered ? '#fff' : palette.stroke;
        if (isTrue(part?.xMirrored)) ctx.setLineDash([5, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
        // centre dot
        ctx.beginPath();
        ctx.arc(c.x, c.y, selected ? 2.5 : 1.5, 0, Math.PI * 2);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    if (origin) this.drawOrigin(origin);

    // add mode: the node about to be placed
    if (this.mode === 'add' && this.pointer && !this.drag) this.drawAddPreview(this.pointer);

    if (this.drag?.type === 'box' && this.pointer) {
      const a = this.drag.start;
      const b = this.pointer;
      ctx.fillStyle = 'rgba(255,230,128,0.08)';
      ctx.strokeStyle = 'rgba(255,230,128,0.7)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.strokeRect(Math.min(a.x, b.x) + 0.5, Math.min(a.y, b.y) + 0.5, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.setLineDash([]);
    }
  }

  private drawGrid() {
    const ctx = this.ctx;
    // grid step: a power of ten in canvas units, at least 24px apart
    let step = Math.pow(10, Math.ceil(Math.log10(24 / this.scale)));
    if (step * this.scale > 120) step /= 2;
    const x0 = Math.floor(this.toCanvas({ x: 0, y: 0 }).x / step) * step;
    const y0 = Math.floor(this.toCanvas({ x: 0, y: 0 }).y / step) * step;
    ctx.lineWidth = 1;
    for (let i = 0, x = x0; i < 2000; i++, x += step) {
      const sx = Math.round(this.toScreen(x, 0).x) + 0.5;
      if (sx > this.width) break;
      ctx.strokeStyle = Math.round(x / step) % 10 === 0 ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.03)';
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, this.height);
      ctx.stroke();
    }
    for (let i = 0, y = y0; i < 2000; i++, y += step) {
      const sy = Math.round(this.toScreen(0, y).y) + 0.5;
      if (sy > this.height) break;
      ctx.strokeStyle = Math.round(y / step) % 10 === 0 ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.03)';
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(this.width, sy);
      ctx.stroke();
    }
  }

  private drawOrigin(origin: { x: number; y: number; z: number }) {
    const ctx = this.ctx;
    for (const profile of ['front', 'side'] as Profile[]) {
      const o = this.profilePos(origin, profile);
      const color = profile === 'front' ? FRONT.stroke : SIDE.stroke;
      const hovered = this.hover?.kind === 'origin' && this.hover.profile === profile;
      ctx.strokeStyle = color;
      ctx.globalAlpha = hovered ? 1 : 0.55;
      ctx.lineWidth = 1;
      // the profile's vertical axis (mirror plane for the front)
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(Math.round(o.x) + 0.5, 0);
      ctx.lineTo(Math.round(o.x) + 0.5, this.height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      ctx.lineWidth = hovered ? 2 : 1.5;
      ctx.beginPath();
      ctx.moveTo(o.x - 7, o.y);
      ctx.lineTo(o.x + 7, o.y);
      ctx.moveTo(o.x, o.y - 7);
      ctx.lineTo(o.x, o.y + 7);
      ctx.stroke();
      ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
      ctx.fillStyle = color;
      ctx.fillText(profile === 'front' ? 'FRONT' : 'SIDE', o.x + 6, 14);
    }
  }

  private drawAddPreview(p: Point) {
    const ctx = this.ctx;
    const from = this.addFrom();
    const hit = this.hover;
    if (hit?.kind === 'node' && from && hit.id !== from.id) {
      // would connect
      const target = this.doc.node(hit.id)!;
      const a = this.profilePos(from, hit.profile);
      const b = this.profilePos(target, hit.profile);
      ctx.strokeStyle = SELECTED;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }
    const r = this.cursorRadius * this.scale;
    const c = this.toCanvas(p);
    const profile = this.profileAt(c);
    const palette = profile === 'front' ? FRONT : SIDE;
    if (from) {
      const a = this.profilePos(from, profile);
      ctx.strokeStyle = palette.stroke;
      ctx.globalAlpha = 0.6;
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 0.8;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(2, r), 0, Math.PI * 2);
    ctx.fillStyle = palette.fill;
    ctx.fill();
    ctx.strokeStyle = palette.stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}

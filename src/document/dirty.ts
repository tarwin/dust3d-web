// Works out what the engine must rebuild by comparing the snapshot about to be
// generated with the last one the engine generated, and writes __dirty flags for it.
//
// The core keeps a cache of every part and component (GeneratedCacheContext) and only
// rebuilds those flagged __dirty="true" (and what contains them: it walks up the
// component tree itself). Diffing instead of flagging inside each edit means every
// change — including undo, redo and edits from code — is covered the same way.

import { type Attrs, type Snapshot, cloneSnapshot, serializeSnapshotXml } from './snapshot.ts';

interface Signatures {
  canvas: string;
  root: string;
  parts: Map<string, string>;
  components: Map<string, string>;
}

function publicAttrs(attrs: Attrs): string {
  const keys = Object.keys(attrs).filter((k) => !k.startsWith('__')).sort();
  return keys.map((k) => `${k}=${attrs[k]}`).join('\u0001');
}

function signatures(s: Snapshot): Signatures {
  // A part's geometry is its own attributes plus its nodes and edges.
  const byPart = new Map<string, string[]>();
  const add = (partId: string | undefined, entry: string) => {
    if (!partId) return;
    let list = byPart.get(partId);
    if (!list) byPart.set(partId, (list = []));
    list.push(entry);
  };
  for (const [id, node] of s.nodes) add(node.partId, `n${id}\u0002${publicAttrs(node)}`);
  for (const [id, edge] of s.edges) add(edge.partId, `e${id}\u0002${publicAttrs(edge)}`);
  const parts = new Map<string, string>();
  for (const [id, part] of s.parts) parts.set(id, `${publicAttrs(part)}\u0003${(byPart.get(id) ?? []).sort().join('\u0003')}`);
  const components = new Map<string, string>();
  for (const [id, component] of s.components) components.set(id, publicAttrs(component));
  return {
    // The origin moves every node. It is all the mesh generator reads from the canvas:
    // the rig type and texture settings apply after generation (texture/rig jobs).
    canvas: `${s.canvas.originX}\u0002${s.canvas.originY}\u0002${s.canvas.originZ}`,
    root: s.rootComponent.children ?? '',
    parts,
    components,
  };
}

export class DirtyTracker {
  private last?: Signatures;

  /** Forget the engine's state (its cache was reset). */
  reset() {
    this.last = undefined;
  }

  /**
   * Snapshot XML for the engine, with __dirty set on what changed since the last call,
   * and whether the root component changed (the XML has no element to carry that).
   * The first call after reset() marks everything dirty.
   */
  engineInput(snapshot: Snapshot): { xml: string; rootDirty: boolean } {
    const next = signatures(snapshot);
    const prev = this.last;
    const all = !prev || prev.canvas !== next.canvas;
    const marked = cloneSnapshot(snapshot);
    for (const [id, part] of marked.parts) part.__dirty = all || prev!.parts.get(id) !== next.parts.get(id) ? 'true' : 'false';
    for (const [id, component] of marked.components)
      component.__dirty = all || prev!.components.get(id) !== next.components.get(id) ? 'true' : 'false';
    const rootDirty = all || prev!.root !== next.root;
    this.last = next;
    return { xml: serializeSnapshotXml(marked, { includeInternal: true }), rootDirty };
  }
}

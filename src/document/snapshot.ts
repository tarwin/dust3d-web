// The Dust3D document as the core sees it (dust3d/base/snapshot.h): string attribute
// maps for every node, edge, part, component and animation. The editor keeps the
// document in this form so attributes it has no UI for yet survive a round trip.
//
// The XML reader/writer mirrors dust3d/base/snapshot_xml.cc: same layout, attributes
// sorted by name (std::map order), "__" attributes of parts and components left out
// of saved files (they carry per-generation state such as __dirty).
//
// Erasable TypeScript only (shared with Node tools).

export type Attrs = Record<string, string>;

export interface Snapshot {
  canvas: Attrs;
  nodes: Map<string, Attrs>;
  edges: Map<string, Attrs>;
  parts: Map<string, Attrs>;
  components: Map<string, Attrs>;
  /** Only "children" (comma separated component ids) and, for the engine, "__dirty". */
  rootComponent: Attrs;
  animations: Map<string, Attrs>;
}

export function emptySnapshot(): Snapshot {
  return {
    canvas: {},
    nodes: new Map(),
    edges: new Map(),
    parts: new Map(),
    components: new Map(),
    rootComponent: {},
    animations: new Map(),
  };
}

export function cloneSnapshot(s: Snapshot): Snapshot {
  const cloneMap = (m: Map<string, Attrs>) => new Map([...m].map(([k, v]) => [k, { ...v }]));
  return {
    canvas: { ...s.canvas },
    nodes: cloneMap(s.nodes),
    edges: cloneMap(s.edges),
    parts: cloneMap(s.parts),
    components: cloneMap(s.components),
    rootComponent: { ...s.rootComponent },
    animations: cloneMap(s.animations),
  };
}

// ---------------------------------------------------------------------------------
// Reading

interface XmlElement {
  name: string;
  attrs: Attrs;
  children: XmlElement[];
}

// Enough XML for snapshot files: elements and attributes; text, comments, the
// declaration and CDATA are skipped. (No DOMParser: this runs in workers and Node.)
function parseXml(xml: string): XmlElement | undefined {
  const root: XmlElement = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  const tag = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[?!][\s\S]*?>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  for (const m of xml.matchAll(tag)) {
    if (!m[2]) continue; // comment, declaration, CDATA
    if (m[1]) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const element: XmlElement = { name: m[2], attrs: parseAttributes(m[3]), children: [] };
    stack[stack.length - 1].children.push(element);
    if (!m[4]) stack.push(element);
  }
  return root.children[0];
}

function parseAttributes(source: string): Attrs {
  const attrs: Attrs = {};
  for (const m of source.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[m[1]] = unescapeXml(m[2] ?? m[3]);
  return attrs;
}

function unescapeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    switch (e.toLowerCase()) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
    }
    return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

export function parseSnapshotXml(xml: string): Snapshot {
  const snapshot = emptySnapshot();
  const canvas = parseXml(xml);
  if (!canvas || canvas.name !== 'canvas') throw new Error('Not a Dust3D model (no <canvas>)');
  snapshot.canvas = canvas.attrs;
  const section = (name: string) => canvas.children.find((c) => c.name === name)?.children ?? [];
  const collect = (name: string, into: Map<string, Attrs>) => {
    for (const el of section(name)) if (el.attrs.id) into.set(el.attrs.id, { ...el.attrs });
  };
  collect('nodes', snapshot.nodes);
  collect('edges', snapshot.edges);
  collect('parts', snapshot.parts);
  collect('animations', snapshot.animations);

  const rootChildren: string[] = [];
  // Old files list parts without components.
  for (const el of section('partIdList')) {
    if (!el.attrs.id) continue;
    const id = newId();
    snapshot.components.set(id, { id, linkData: el.attrs.id, linkDataType: 'partId' });
    rootChildren.push(id);
  }
  const loadComponents = (elements: XmlElement[]): string[] => {
    const ids: string[] = [];
    for (const el of elements) {
      const id = el.attrs.id;
      if (!id) continue;
      ids.push(id);
      const component = { ...el.attrs };
      const children = loadComponents(el.children);
      // Upstream stores "children" even when empty; keep the same shape.
      component.children = children.join(',');
      snapshot.components.set(id, component);
    }
    return ids;
  };
  if (canvas.children.some((c) => c.name === 'components')) rootChildren.push(...loadComponents(section('components')));
  if (rootChildren.length || canvas.children.some((c) => c.name === 'components')) snapshot.rootComponent.children = rootChildren.join(',');
  return snapshot;
}

// ---------------------------------------------------------------------------------
// Writing

export interface SerializeOptions {
  /** Keep "__" attributes (for the engine: __dirty). Saved files leave them out. */
  includeInternal?: boolean;
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;'));
}

function sortedKeys(o: object): string[] {
  // std::map<std::string, ...> iterates in byte order
  return Object.keys(o).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function attributes(attrs: Attrs, skip: (key: string) => boolean): string {
  let out = '';
  for (const key of sortedKeys(attrs)) if (!skip(key)) out += ` ${key}="${escapeXml(attrs[key])}"`;
  return out;
}

function sortedValues(m: Map<string, Attrs>): Attrs[] {
  return [...m.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((k) => m.get(k)!);
}

export function serializeSnapshotXml(s: Snapshot, options: SerializeOptions = {}): string {
  const internal = (key: string) => !options.includeInternal && key.startsWith('__');
  const none = () => false;
  const out: string[] = ['<?xml version="1.0" encoding="UTF-8"?>\n'];
  out.push(`<canvas${attributes(s.canvas, none)}>\n`);

  out.push(' <nodes>\n');
  for (const node of sortedValues(s.nodes)) out.push(`  <node${attributes(node, none)}/>\n`);
  out.push(' </nodes>\n');

  out.push(' <edges>\n');
  for (const edge of sortedValues(s.edges)) out.push(`  <edge${attributes(edge, none)}/>\n`);
  out.push(' </edges>\n');

  out.push(' <parts>\n');
  for (const part of sortedValues(s.parts)) out.push(`  <part${attributes(part, internal)}/>\n`);
  out.push(' </parts>\n');

  if (s.rootComponent.children !== undefined) {
    out.push(' <components>\n');
    const visited = new Set<string>();
    const writeComponent = (id: string, depth: number) => {
      const component = s.components.get(id);
      if (!component || visited.has(id)) return; // guard against cycles
      visited.add(id);
      const prefix = ' '.repeat(depth);
      out.push(`${prefix}  <component${attributes(component, (k) => k === 'children' || internal(k))}>\n`);
      for (const child of splitIds(component.children)) writeComponent(child, depth + 1);
      out.push(`${prefix}  </component>\n`);
    };
    for (const id of splitIds(s.rootComponent.children)) writeComponent(id, 0);
    out.push(' </components>\n');
  }

  out.push(' <animations>\n');
  for (const animation of sortedValues(s.animations)) out.push(`  <animation${attributes(animation, none)}/>\n`);
  out.push(' </animations>\n');
  out.push('</canvas>\n');
  return out.join('');
}

// ---------------------------------------------------------------------------------
// Helpers

export function splitIds(list: string | undefined): string[] {
  return list ? list.split(',').filter(Boolean) : [];
}

/** A Dust3D id: a UUID in braces (QUuid style). */
export function newId(): string {
  return `{${crypto.randomUUID()}}`;
}

/** Number formatting as upstream writes it (std::to_string: six decimals). */
export function formatNumber(value: number): string {
  return (Object.is(value, -0) ? 0 : value).toFixed(6);
}

export function isTrue(value: string | undefined): boolean {
  return value === 'true' || value === 'True' || value === '1';
}

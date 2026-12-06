// Reader and writer for Dust3D's .ds3 container (dust3d/base/ds3_file.cc).
//
//   <0xd3 0x3d>DUST3D 1.0 xml <10-digit header length>\r\n
//   <?xml ...?><ds3><model name="model.xml" offset=".." size=".."/><asset .../></ds3>
//   <binary items, offsets relative to the end of the header>
//
// Runs anywhere (page, worker, Node): no DOM. Erasable TypeScript only, so Node can
// load it with type stripping (tools/test-models.ts).

export interface Ds3Item {
  type: string; // "model" | "asset"
  name: string; // "model.xml", "images/<uuid>.png", "models/<uuid>.glb", "canvas.png"
  offset: number;
  size: number;
}

export interface Ds3File {
  items: Ds3Item[];
  get(name: string): Uint8Array | undefined;
  /** The snapshot XML the engine generates from. */
  modelXml: string;
}

const MAGIC = 'DUST3D';

export function readDs3(bytes: Uint8Array): Ds3File {
  const newline = bytes.indexOf(0x0a);
  if (newline < 0) throw new Error('Not a .ds3 file (no header line)');
  // The first line may start with the two magic bytes 0xd3 0x3d.
  const firstLine = latin1(bytes.subarray(0, newline)).replace(/\r$/, '');
  const tokens = firstLine.split(' ');
  const app = tokens[0]?.replace(/^\xd3=/, '');
  if (tokens.length < 4 || app !== MAGIC) throw new Error('Not a .ds3 file');
  if (tokens[1] !== '1.0') throw new Error(`Unsupported .ds3 version ${tokens[1]}`);
  if (tokens[2] !== 'xml') throw new Error(`Unsupported .ds3 header format ${tokens[2]}`);
  const binaryOffset = Number(tokens[3]);
  if (!Number.isFinite(binaryOffset) || binaryOffset > bytes.length) throw new Error('Bad .ds3 header length');

  const headerXml = new TextDecoder().decode(bytes.subarray(newline + 1, binaryOffset));
  const items: Ds3Item[] = [];
  // The header is machine-written and flat; a tag scan is enough.
  for (const match of headerXml.matchAll(/<(model|asset)\b([^>]*)\/?>/g)) {
    const attrs = parseAttributes(match[2]);
    const item: Ds3Item = {
      type: match[1],
      name: (attrs.name ?? '').trim(),
      offset: Number(attrs.offset),
      size: Number(attrs.size),
    };
    if (!(item.offset >= 0 && item.size >= 0)) continue;
    if (binaryOffset + item.offset + item.size > bytes.length) continue;
    items.push(item);
  }

  const byName = new Map(items.map((item) => [item.name, item]));
  const get = (name: string) => {
    const item = byName.get(name);
    if (!item) return undefined;
    const start = binaryOffset + item.offset;
    return bytes.subarray(start, start + item.size);
  };
  const model = get('model.xml');
  if (!model) throw new Error('.ds3 file has no model.xml');
  return { items, get, modelXml: new TextDecoder().decode(model) };
}

export function writeDs3(entries: { name: string; type: 'model' | 'asset'; data: Uint8Array }[]): Uint8Array {
  let offset = 0;
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<ds3>'];
  for (const entry of entries) {
    lines.push(`    <${entry.type} name="${escapeAttribute(entry.name)}" offset="${offset}" size="${entry.data.length}"/>`);
    offset += entry.data.length;
  }
  lines.push('</ds3>', '');
  const header = new TextEncoder().encode(lines.join('\n'));
  // The length in the first line counts the first line itself (fixed width: 10 digits).
  const firstLineLength = 2 + `${MAGIC} 1.0 xml 0000000000\r\n`.length;
  const binaryOffset = firstLineLength + header.length;
  const firstLine = new Uint8Array(firstLineLength);
  firstLine.set([0xd3, 0x3d]);
  firstLine.set(new TextEncoder().encode(`${MAGIC} 1.0 xml ${String(binaryOffset).padStart(10, '0')}\r\n`), 2);

  const out = new Uint8Array(binaryOffset + offset);
  out.set(firstLine, 0);
  out.set(header, firstLineLength);
  let at = binaryOffset;
  for (const entry of entries) {
    out.set(entry.data, at);
    at += entry.data.length;
  }
  return out;
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of source.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)) attrs[m[1]] = m[2];
  return attrs;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

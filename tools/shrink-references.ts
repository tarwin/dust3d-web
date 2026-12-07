// Re-encodes the reference image (canvas.png) of each example model as JPEG: they are
// photos, which PNG stores at four or five times the size. The name stays canvas.png,
// as the desktop expects; image loaders (the browser's, Qt's) go by the bytes.
//
// Transparent pixels are filled with the editor's canvas colour, which the reference is
// drawn over, so they look the same there. An image stays PNG unless the JPEG is at most
// half its size (the blank placeholders some models carry).
//   node tools/shrink-references.ts [file.ds3 ...]   (default: every example model)

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDs3, writeDs3 } from '../src/ds3.ts';
import { encodeJpeg } from './jpeg.ts';
import { decodePng } from './png.ts';

const CANVAS = [0x20, 0x23, 0x29]; // --canvas in src/style.css
const QUALITY = 85;

const isPng = (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/** The file with its reference as JPEG, or undefined when that would not pay. */
export function shrinkReference(bytes: Uint8Array): { bytes: Uint8Array; before: number; after: number } | undefined {
  const ds3 = readDs3(bytes);
  const png = ds3.get('canvas.png');
  if (!png || !isPng(png)) return undefined;
  const { rgba, width, height } = decodePng(png);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255;
    if (a === 1) continue;
    for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(rgba[i + c] * a + CANVAS[c] * (1 - a));
    rgba[i + 3] = 255;
  }
  const jpeg = encodeJpeg(rgba, width, height, QUALITY);
  if (jpeg.length > png.length / 2) return undefined;
  const entries = ds3.items.map((item) => ({
    name: item.name,
    type: item.type as 'model' | 'asset',
    data: item.name === 'canvas.png' ? jpeg : ds3.get(item.name)!,
  }));
  return { bytes: writeDs3(entries), before: png.length, after: jpeg.length };
}

if (import.meta.main) {
  const root = new URL('..', import.meta.url).pathname;
  const models = join(root, 'public/models');
  const args = process.argv.slice(2);
  const paths = args.length ? args : (JSON.parse(await readFile(join(models, 'index.json'), 'utf8')) as string[]).map((p) => join(models, p));
  let saved = 0;
  for (const path of paths) {
    const result = shrinkReference(new Uint8Array(await readFile(path)));
    if (!result) {
      console.log(`kept  ${path.replace(`${models}/`, '')}`);
      continue;
    }
    await writeFile(path, result.bytes);
    saved += result.before - result.after;
    console.log(`jpeg  ${path.replace(`${models}/`, '')}: ${(result.before / 1024).toFixed(0)} KB → ${(result.after / 1024).toFixed(0)} KB`);
  }
  console.log(`saved ${(saved / 1048576).toFixed(1)} MB`);
}

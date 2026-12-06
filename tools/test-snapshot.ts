// Round trips: every test model's model.xml must re-serialize byte for byte, and
// saving through EditorDocument must keep the model and every asset.
//   node tools/test-snapshot.ts
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readDs3 } from '../src/ds3.ts';
import { EditorDocument } from '../src/document/document.ts';
import { parseSnapshotXml, serializeSnapshotXml } from '../src/document/snapshot.ts';

const root = new URL('..', import.meta.url).pathname;
const paths: string[] = JSON.parse(await readFile(join(root, 'public/models/index.json'), 'utf8'));
let failures = 0;
for (const path of paths) {
  const bytes = new Uint8Array(await readFile(join(root, 'public/models', path)));
  const original = readDs3(bytes);
  const xml = original.modelXml;
  const again = serializeSnapshotXml(parseSnapshotXml(xml));
  // save and reopen
  const saved = readDs3(EditorDocument.fromDs3(bytes, path).toDs3());
  const assetsKept = original.items.every((item) => {
    const a = original.get(item.name)!;
    const b = saved.get(item.name);
    return !!b && b.length === a.length && b.every((v, i) => v === a[i]);
  });
  if (again === xml && saved.modelXml === xml && assetsKept && saved.items.length === original.items.length) {
    console.log(`ok    ${path} (${original.items.length} items)`);
    continue;
  }
  if (again === xml) {
    failures++;
    console.log(`SAVE  ${path}: model ${saved.modelXml === xml ? 'same' : 'differs'}, assets ${assetsKept ? 'kept' : 'differ'}`);
    continue;
  }
  failures++;
  const a = xml.split('\n');
  const b = again.split('\n');
  const line = a.findIndex((l, i) => l !== b[i]);
  console.log(`DIFF  ${path} line ${line + 1}\n  file: ${a[line]?.slice(0, 200)}\n  ours: ${b[line]?.slice(0, 200)}`);
}
process.exit(failures ? 1 : 0);

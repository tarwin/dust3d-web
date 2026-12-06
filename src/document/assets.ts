// What the engine needs from a document's .ds3 assets: imported models (models/<id>.glb)
// and the images components use (images/<id>.png), plus the images embedded in each
// .glb, which JS decodes for the engine (it has no image codecs).

export interface AssetLike {
  name: string;
  data: Uint8Array;
}

export interface EngineAssets {
  models: { id: string; glb: Uint8Array }[];
  images: { id: string; encoded: Uint8Array }[];
  /** encoded images inside the .glb files, decoded and registered by their bytes */
  embedded: Uint8Array[];
}

const ID = /^(?:models|images)\/(\{[0-9a-fA-F-]+\})\.(?:glb|png|jpe?g)$/;

export function engineAssets(assets: AssetLike[]): EngineAssets {
  const out: EngineAssets = { models: [], images: [], embedded: [] };
  for (const asset of assets) {
    const id = ID.exec(asset.name)?.[1];
    if (!id) continue;
    if (asset.name.startsWith('models/')) {
      out.models.push({ id, glb: asset.data });
      out.embedded.push(...glbImages(asset.data));
    } else {
      out.images.push({ id, encoded: asset.data });
    }
  }
  return out;
}

/** The encoded images (bufferView-backed) inside a binary glTF. */
export function glbImages(glb: Uint8Array): Uint8Array[] {
  try {
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    if (glb.length < 20 || view.getUint32(0, true) !== 0x46546c67) return [];
    let json: any;
    let bin: Uint8Array | undefined;
    for (let at = 12; at + 8 <= glb.length; ) {
      const length = view.getUint32(at, true);
      const type = view.getUint32(at + 4, true);
      const chunk = glb.subarray(at + 8, at + 8 + length);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
      else if (type === 0x004e4942) bin = chunk;
      at += 8 + length;
    }
    if (!json || !bin) return [];
    const out: Uint8Array[] = [];
    for (const image of json.images ?? []) {
      const bufferView = json.bufferViews?.[image.bufferView];
      if (!bufferView) continue;
      const offset = bufferView.byteOffset ?? 0;
      const length = bufferView.byteLength ?? 0;
      if (length > 0 && offset + length <= bin.length) out.push(bin.subarray(offset, offset + length));
    }
    return out;
  } catch {
    return [];
  }
}

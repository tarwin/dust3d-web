// Picking files and turning images into the PNGs a .ds3 stores.

/** Opens the file picker; resolves undefined when cancelled. */
export function pickFile(accept: string): Promise<File | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0]);
    input.oncancel = () => resolve(undefined);
    input.click();
  });
}

/** Any image the browser can read, as PNG bytes (a PNG is kept as it is). Throws when unreadable. */
export async function imageToPng(file: Blob): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file);
  try {
    if (file.type === 'image/png') return new Uint8Array(await file.arrayBuffer());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  } finally {
    bitmap.close();
  }
}

/**
 * Bytes for a reference image (the .ds3's canvas.png): a JPEG or PNG as it is (the
 * name stays canvas.png; image loaders go by the bytes), anything else as JPEG when it
 * is opaque (photos, at a fraction of PNG's size) and as PNG when it is not.
 */
export async function referenceImageBytes(file: Blob): Promise<Uint8Array> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const bitmap = await createImageBitmap(file); // throws when unreadable, also for JPEG and PNG
  try {
    if (jpeg || png) return bytes;
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let opaque = true;
    for (let i = 3; i < pixels.length && opaque; i += 4) opaque = pixels[i] === 255;
    const blob = await canvas.convertToBlob(opaque ? { type: 'image/jpeg', quality: 0.85 } : { type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

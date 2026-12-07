// Minimal baseline JPEG encoder (JFIF, 4:2:0, the standard tables of ITU T.81 Annex K),
// for re-encoding reference photos in Node, which has no image codecs.

// Annex K.1 quantisation tables, in natural (row-major) order
const LUMA_Q = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_Q = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  ...new Array(32).fill(99),
];

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43,
  36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

// Annex K.3 Huffman tables: code counts per length 1..16, then the symbols
const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_LUMA_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
  0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
  0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
  0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_CHROMA_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91,
  0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58,
  0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
  0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

interface Huffman {
  code: Uint16Array;
  size: Uint8Array;
}

/** Canonical codes from counts per length (T.81 Annex C). */
function huffman(bits: number[], values: number[]): Huffman {
  if (bits.reduce((a, b) => a + b, 0) !== values.length) throw new Error('Huffman table: counts and symbols disagree');
  const code = new Uint16Array(256);
  const size = new Uint8Array(256);
  let next = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < bits[length - 1]; i++) {
      code[values[k]] = next++;
      size[values[k]] = length;
      k++;
    }
    next <<= 1;
  }
  return { code, size };
}

function scaledTable(base: number[], quality: number): number[] {
  const q = Math.max(1, Math.min(100, quality));
  const scale = q < 50 ? 5000 / q : 200 - 2 * q;
  return base.map((v) => Math.max(1, Math.min(255, Math.floor((v * scale + 50) / 100))));
}

// separable DCT-II: COS[u * 8 + x] = C(u)/2 · cos((2x + 1)uπ/16)
const COS = new Float64Array(64);
for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) COS[u * 8 + x] = (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * x + 1) * u * Math.PI) / 16);

class BitWriter {
  bytes: number[] = [];
  private acc = 0;
  private count = 0;
  write(value: number, length: number) {
    for (let i = length - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >> i) & 1);
      if (++this.count === 8) this.flushByte();
    }
  }
  private flushByte() {
    this.bytes.push(this.acc);
    if (this.acc === 0xff) this.bytes.push(0); // byte stuffing
    this.acc = 0;
    this.count = 0;
  }
  /** Pads the last byte with ones. */
  end() {
    while (this.count) this.write(1, 1);
  }
}

/** RGBA8 (alpha ignored) to a baseline JPEG. */
export function encodeJpeg(rgba: Uint8Array, width: number, height: number, quality = 85): Uint8Array {
  const lumaQ = scaledTable(LUMA_Q, quality);
  const chromaQ = scaledTable(CHROMA_Q, quality);
  const dcLuma = huffman(DC_LUMA_BITS, DC_VALUES);
  const dcChroma = huffman(DC_CHROMA_BITS, DC_VALUES);
  const acLuma = huffman(AC_LUMA_BITS, AC_LUMA_VALUES);
  const acChroma = huffman(AC_CHROMA_BITS, AC_CHROMA_VALUES);

  // planes, the size padded to whole 16×16 MCUs by repeating the edge pixels
  const w = Math.ceil(width / 16) * 16;
  const h = Math.ceil(height / 16) * 16;
  const Y = new Float32Array(w * h);
  const Cb = new Float32Array(w * h);
  const Cr = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(y, height - 1);
    for (let x = 0; x < w; x++) {
      const o = (sy * width + Math.min(x, width - 1)) * 4;
      const [r, g, b] = [rgba[o], rgba[o + 1], rgba[o + 2]];
      const i = y * w + x;
      Y[i] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
      Cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
      Cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
  }

  const out = new BitWriter();
  const block = new Float64Array(64);
  const temp = new Float64Array(64);
  const previous = [0, 0, 0];
  const encodeBlock = (component: number, q: number[], dc: Huffman, ac: Huffman) => {
    // rows, then columns
    for (let y = 0; y < 8; y++)
      for (let u = 0; u < 8; u++) {
        let s = 0;
        for (let x = 0; x < 8; x++) s += block[y * 8 + x] * COS[u * 8 + x];
        temp[y * 8 + u] = s;
      }
    const coefficients = new Int32Array(64);
    for (let u = 0; u < 8; u++)
      for (let v = 0; v < 8; v++) {
        let s = 0;
        for (let y = 0; y < 8; y++) s += temp[y * 8 + u] * COS[v * 8 + y];
        coefficients[v * 8 + u] = Math.round(s / q[v * 8 + u]);
      }
    const emit = (table: Huffman, symbol: number) => out.write(table.code[symbol], table.size[symbol]);
    const magnitude = (value: number) => {
      const size = value === 0 ? 0 : 32 - Math.clz32(Math.abs(value));
      return { size, bits: value < 0 ? value + (1 << size) - 1 : value };
    };
    const diff = coefficients[0] - previous[component];
    previous[component] = coefficients[0];
    const d = magnitude(diff);
    emit(dc, d.size);
    if (d.size) out.write(d.bits, d.size);
    let run = 0;
    for (let k = 1; k < 64; k++) {
      const value = coefficients[ZIGZAG[k]];
      if (value === 0) {
        run++;
        continue;
      }
      while (run > 15) {
        emit(ac, 0xf0); // sixteen zeros
        run -= 16;
      }
      const m = magnitude(value);
      emit(ac, (run << 4) | m.size);
      out.write(m.bits, m.size);
      run = 0;
    }
    if (run) emit(ac, 0x00); // end of block
  };

  for (let my = 0; my < h; my += 16)
    for (let mx = 0; mx < w; mx += 16) {
      for (const [bx, by] of [[0, 0], [8, 0], [0, 8], [8, 8]]) {
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) block[y * 8 + x] = Y[(my + by + y) * w + mx + bx + x];
        encodeBlock(0, lumaQ, dcLuma, acLuma);
      }
      for (const [plane, component] of [[Cb, 1], [Cr, 2]] as [Float32Array, number][]) {
        // 2×2 average
        for (let y = 0; y < 8; y++)
          for (let x = 0; x < 8; x++) {
            const i = (my + y * 2) * w + mx + x * 2;
            block[y * 8 + x] = (plane[i] + plane[i + 1] + plane[i + w] + plane[i + w + 1]) / 4;
          }
        encodeBlock(component, chromaQ, dcChroma, acChroma);
      }
    }
  out.end();

  // markers
  const bytes: number[] = [];
  const marker = (code: number, body: number[]) => bytes.push(0xff, code, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body);
  bytes.push(0xff, 0xd8); // SOI
  marker(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]); // JFIF 1.1, no thumbnail
  marker(0xdb, [0, ...ZIGZAG.map((i) => lumaQ[i]), 1, ...ZIGZAG.map((i) => chromaQ[i])]);
  marker(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  marker(0xc4, [
    0x00, ...DC_LUMA_BITS, ...DC_VALUES,
    0x10, ...AC_LUMA_BITS, ...AC_LUMA_VALUES,
    0x01, ...DC_CHROMA_BITS, ...DC_VALUES,
    0x11, ...AC_CHROMA_BITS, ...AC_CHROMA_VALUES,
  ]);
  marker(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
  const result = new Uint8Array(bytes.length + out.bytes.length + 2);
  result.set(bytes);
  result.set(out.bytes, bytes.length);
  result.set([0xff, 0xd9], bytes.length + out.bytes.length); // EOI
  return result;
}

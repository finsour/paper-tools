// A baseline JPEG encoder written from ITU-T T.81 | ISO/IEC 10918-1: the forward DCT (A.3.3), quantisation
// (A.3.4), sequential Huffman encoding (F.1.2: DC differences and AC run/size symbols, F.1.2.3 byte stuffing), the example tables
// of Annex K.1 (quantisation) scaled by a quality factor, Huffman tables made for each image by the procedure of Annex K.2 (code
// sizes from symbol frequencies, limited to 16 bits); the colour model from JFIF 1.02 (RGB to YCbCr, full-range BT.601) and the
// Adobe APP14 segment (Adobe Technical Note 5116) to mark CMYK as untransformed. No code from other encoders.

import { ZIGZAG } from './types.js';

export interface JpegEncodeOptions {
  /** 0.01..1. The Annex K tables are scaled by 50 / q below q = 50 and by 2 - 2q above it, as quality is commonly understood. */
  quality: number;
  /** Chroma sampling of colour images: '420' halves both directions (the default), '422' halves the width, '444' keeps it. */
  subsampling?: '420' | '422' | '444';
}

/** Annex K, Table K.1 (luminance) and Table K.2 (chrominance), in natural (row-major) order. */
const LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51,
  87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99,
];

/** A quantisation table for `quality` (0.01..1), in zigzag order as DQT stores it; entries 1..255 (8-bit tables). */
export function quantTable(base: readonly number[], quality: number): Uint16Array {
  const q = Math.min(100, Math.max(1, Math.round(quality * 100)));
  const scale = q < 50 ? 5000 / q : 200 - 2 * q;
  const t = new Uint16Array(64);
  for (let k = 0; k < 64; k++) t[k] = Math.min(255, Math.max(1, Math.floor((base[ZIGZAG[k]] * scale + 50) / 100)));
  return t;
}

// ---- forward DCT (A.3.3): F(u) = 1/2 C(u) sum_x f(x) cos((2x+1) u pi / 16), separable. With s = f(x) + f(7-x) and d = f(x) - f(7-x)
// (x = 0..3), even u needs only s and odd u only d; the even half splits the same way once more (u = 0, 4 and u = 2, 6). K(n) is
// 1/2 cos(n pi / 16), and also the weight of u = 0 for n = 4.
const K = (n: number) => Math.cos((n * Math.PI) / 16) / 2;
const K1 = K(1);
const K2 = K(2);
const K3 = K(3);
const K4 = K(4);
const K5 = K(5);
const K6 = K(6);
const K7 = K(7);

/**
 * Forward DCT and quantisation of the 8x8 block of `plane` at `p`. Writes zigzag integers to `out` and returns the zigzag position of
 * the last one that is not zero (0 when only the DC value may be). `rq` holds the reciprocals of the quantisation table.
 */
function fdctQuant(
  plane: Uint8Array,
  p: number,
  stride: number,
  tmp: Float64Array,
  rq: Float64Array,
  out: Int16Array,
  o: number,
): number {
  for (let r = 0; r < 64; r += 8, p += stride) {
    const x0 = plane[p];
    const x1 = plane[p + 1];
    const x2 = plane[p + 2];
    const x3 = plane[p + 3];
    const x4 = plane[p + 4];
    const x5 = plane[p + 5];
    const x6 = plane[p + 6];
    const x7 = plane[p + 7];
    const s0 = x0 + x7;
    const s1 = x1 + x6;
    const s2 = x2 + x5;
    const s3 = x3 + x4;
    const d0 = x0 - x7;
    const d1 = x1 - x6;
    const d2 = x2 - x5;
    const d3 = x3 - x4;
    tmp[r] = K4 * (s0 + s3 + s1 + s2);
    tmp[r + 4] = K4 * (s0 + s3 - s1 - s2);
    tmp[r + 2] = K2 * (s0 - s3) + K6 * (s1 - s2);
    tmp[r + 6] = K6 * (s0 - s3) - K2 * (s1 - s2);
    tmp[r + 1] = K1 * d0 + K3 * d1 + K5 * d2 + K7 * d3;
    tmp[r + 3] = K3 * d0 - K7 * d1 - K1 * d2 - K5 * d3;
    tmp[r + 5] = K5 * d0 - K1 * d1 + K7 * d2 + K3 * d3;
    tmp[r + 7] = K7 * d0 - K5 * d1 + K3 * d2 - K1 * d3;
  }
  for (let c = 0; c < 8; c++) {
    const x0 = tmp[c];
    const x1 = tmp[c + 8];
    const x2 = tmp[c + 16];
    const x3 = tmp[c + 24];
    const x4 = tmp[c + 32];
    const x5 = tmp[c + 40];
    const x6 = tmp[c + 48];
    const x7 = tmp[c + 56];
    const s0 = x0 + x7;
    const s1 = x1 + x6;
    const s2 = x2 + x5;
    const s3 = x3 + x4;
    const d0 = x0 - x7;
    const d1 = x1 - x6;
    const d2 = x2 - x5;
    const d3 = x3 - x4;
    tmp[c] = K4 * (s0 + s3 + s1 + s2);
    tmp[c + 32] = K4 * (s0 + s3 - s1 - s2);
    tmp[c + 16] = K2 * (s0 - s3) + K6 * (s1 - s2);
    tmp[c + 48] = K6 * (s0 - s3) - K2 * (s1 - s2);
    tmp[c + 8] = K1 * d0 + K3 * d1 + K5 * d2 + K7 * d3;
    tmp[c + 24] = K3 * d0 - K7 * d1 - K1 * d2 - K5 * d3;
    tmp[c + 40] = K5 * d0 - K1 * d1 + K7 * d2 + K3 * d3;
    tmp[c + 56] = K7 * d0 - K5 * d1 + K3 * d2 - K1 * d3;
  }
  // The level shift (samples - 128) only moves the DC value, by 128 * 8. Adding 2^14 + 1/2 and cutting the fraction rounds half up,
  // as Math.round does, for every value a quantised coefficient can have.
  out[o] = ((tmp[0] - 1024) * rq[0] + 16384.5) | 0;
  out[o] -= 16384;
  let last = 0;
  for (let k = 1; k < 64; k++) {
    const v = ((tmp[ZIGZAG[k]] * rq[k] + 16384.5) | 0) - 16384;
    if (v !== 0) {
      // Baseline AC values have at most 10 bits (F.1.2.2, Table F.2).
      out[o + k] = v > 1023 ? 1023 : v < -1023 ? -1023 : v;
      last = k;
    }
  }
  return last;
}

/** Magnitude category (SSSS, F.1.2.1): the number of bits of |v|. */
const category = (v: number): number => (v === 0 ? 0 : 32 - Math.clz32(v < 0 ? -v : v));

interface Plane {
  /** Samples padded to whole blocks of this component. */
  data: Uint8Array;
  bw: number;
  bh: number;
  h: number;
  v: number;
  tq: number;
}

/** Huffman code sizes by Annex K.2 (Figures K.1 to K.3) from symbol frequencies; returns BITS (16 counts) and HUFFVAL. */
export function huffmanTable(freq: Uint32Array): { bits: Uint8Array; values: Uint8Array } {
  const f = new Float64Array(257);
  for (let i = 0; i < 256; i++) f[i] = freq[i];
  for (;;) {
    const t = sizesFor(f.slice());
    if (t) return t;
    // A code longer than 32 bits (frequencies that grow like Fibonacci numbers): halve them, keeping every symbol, and try again.
    for (let i = 0; i < 256; i++) if (f[i]) f[i] = Math.ceil(f[i] / 2);
  }
}

function sizesFor(f: Float64Array): { bits: Uint8Array; values: Uint8Array } | undefined {
  f[256] = 1; // reserved, so no real code is all ones
  const size = new Int32Array(257);
  const others = new Int32Array(257).fill(-1);
  for (;;) {
    // V1: least frequency (largest index on ties); V2: next least.
    let v1 = -1;
    let v2 = -1;
    for (let i = 0; i < 257; i++) {
      if (f[i] === 0) continue;
      if (v1 < 0 || f[i] <= f[v1]) {
        v2 = v1;
        v1 = i;
      } else if (v2 < 0 || f[i] <= f[v2]) v2 = i;
    }
    if (v2 < 0) break;
    f[v1] += f[v2];
    f[v2] = 0;
    size[v1]++;
    let e = v1;
    while (others[e] >= 0) {
      e = others[e];
      size[e]++;
    }
    others[e] = v2;
    size[v2]++;
    e = v2;
    while (others[e] >= 0) {
      e = others[e];
      size[e]++;
    }
  }
  const count = new Int32Array(33);
  for (let i = 0; i < 257; i++) {
    if (size[i] > 32) return undefined;
    if (size[i]) count[size[i]]++;
  }
  // K.3: no code longer than 16 bits.
  for (let i = 32; i > 16; i--) {
    while (count[i] > 0) {
      let j = i - 2;
      while (count[j] === 0) j--;
      count[i] -= 2;
      count[i - 1]++;
      count[j + 1] += 2;
      count[j]--;
    }
  }
  let i = 16;
  while (count[i] === 0) i--;
  count[i]--; // drop the reserved symbol's code
  const bits = new Uint8Array(16);
  for (let k = 1; k <= 16; k++) bits[k - 1] = count[k];
  // HUFFVAL: symbols by code size, then by value (K.2, Figure K.4).
  const values: number[] = [];
  for (let len = 1; len <= 32; len++) for (let s = 0; s < 256; s++) if (size[s] === len) values.push(s);
  return {
    bits,
    values: Uint8Array.from(
      values.slice(
        0,
        bits.reduce((a, b) => a + b, 0),
      ),
    ),
  };
}

/** Code and length per symbol from BITS and HUFFVAL (C.2: canonical codes). */
function codes(t: { bits: Uint8Array; values: Uint8Array }): Codes {
  const code = new Uint16Array(256);
  const len = new Uint8Array(256);
  let c = 0;
  let k = 0;
  for (let l = 1; l <= 16; l++) {
    for (let i = 0; i < t.bits[l - 1]; i++, k++) {
      code[t.values[k]] = c++;
      len[t.values[k]] = l;
    }
    c <<= 1;
  }
  return { code, len };
}

interface Codes {
  code: Uint16Array;
  len: Uint8Array;
}

/** Entropy-coded bytes with 0xFF stuffed (F.1.2.3). */
class BitWriter {
  private buf: Uint8Array;
  private n = 0;
  private acc = 0;
  private cnt = 0;
  constructor(size: number) {
    this.buf = new Uint8Array(Math.max(1024, size));
  }

  /** Appends the low `bits` (at most 16) of `value`. Under 8 bits wait in `acc` between calls, so 32 bits always hold them. */
  private put(value: number, bits: number): void {
    const acc = (this.acc << bits) | value;
    let cnt = this.cnt + bits;
    while (cnt >= 8) {
      cnt -= 8;
      const b = (acc >>> cnt) & 0xff;
      this.buf[this.n++] = b;
      if (b === 0xff) this.buf[this.n++] = 0;
    }
    this.acc = acc & 0xff;
    this.cnt = cnt;
  }

  /** One block: the DC difference, then the AC run/size symbols and values up to zigzag position `end`. */
  block(z: Int16Array, off: number, end: number, diff: number, dc: Codes, ac: Codes): void {
    // The longest block is under 64 * (16 + 11) bits, doubled at worst by stuffing.
    if (this.n + 512 > this.buf.length) {
      const nb = new Uint8Array(this.buf.length * 2);
      nb.set(this.buf);
      this.buf = nb;
    }
    const { code, len } = ac;
    const d = category(diff);
    this.put(dc.code[d], dc.len[d]);
    // Negative values are sent as v - 1 in their low bits (F.1.2.1).
    this.put((diff < 0 ? diff - 1 : diff) & ((1 << d) - 1), d);
    let run = 0;
    for (let k = 1; k <= end; k++) {
      const v = z[off + k];
      if (v === 0) {
        run++;
        continue;
      }
      while (run > 15) {
        this.put(code[0xf0], len[0xf0]);
        run -= 16;
      }
      const s = category(v);
      const sym = (run << 4) | s;
      this.put(code[sym], len[sym]);
      this.put((v < 0 ? v - 1 : v) & ((1 << s) - 1), s);
      run = 0;
    }
    if (end < 63) this.put(code[0], len[0]);
  }

  /** Pads the last byte with 1 bits and returns the bytes. */
  finish(): Uint8Array {
    if (this.cnt > 0) {
      const pad = 8 - this.cnt;
      const b = ((this.acc << pad) | ((1 << pad) - 1)) & 0xff;
      this.buf[this.n++] = b;
      if (b === 0xff) this.buf[this.n++] = 0;
    }
    return this.buf.subarray(0, this.n);
  }
}

/**
 * Encodes interleaved 8-bit samples as a baseline JPEG: 1 component (gray, JFIF), 3 (RGB, stored as YCbCr, JFIF), or 4 (CMYK, stored
 * as is with an Adobe segment saying so). Huffman tables are made for the image.
 */
export function encodeJpeg(
  samples: Uint8Array,
  width: number,
  height: number,
  components: 1 | 3 | 4,
  opts: JpegEncodeOptions,
): Uint8Array {
  if (!(width > 0 && height > 0 && width <= 65535 && height <= 65535)) throw new Error('JPEG size out of range');
  if (samples.length < width * height * components) throw new Error('not enough samples');
  const sub = components === 3 ? (opts.subsampling ?? '420') : '444';
  const hmax = sub === '444' ? 1 : 2;
  const vmax = sub === '420' ? 2 : 1;
  const mcusX = Math.ceil(width / (8 * hmax));
  const mcusY = Math.ceil(height / (8 * vmax));
  const qLuma = quantTable(LUMA, opts.quality);
  const qChroma = quantTable(CHROMA, opts.quality);
  const tables = components === 3 ? [qLuma, qChroma] : [qLuma];

  // Component planes, padded by repeating the last row and column out to whole MCUs.
  const planes: Plane[] = [];
  const padded = (src: (i: number) => number, h: number, v: number, tq: number): Plane => {
    const bw = mcusX * h;
    const bh = mcusY * v;
    const pw = bw * 8;
    const ph = bh * 8;
    const data = new Uint8Array(pw * ph);
    for (let y = 0; y < ph; y++) {
      const sy = Math.min(height - 1, y);
      for (let x = 0; x < pw; x++) data[y * pw + x] = src(sy * width + Math.min(width - 1, x));
    }
    return { data, bw, bh, h, v, tq };
  };
  if (components === 3) {
    // Y at full size and Cb, Cr averaged over each hmax x vmax cell, straight from the RGB samples (edges repeated).
    const yw = mcusX * hmax * 8;
    const yh = mcusY * vmax * 8;
    const Y = new Uint8Array(yw * yh);
    // JFIF's weights in 16-bit fixed point (each row of the matrix sums to 65536 or 0), rounded half up.
    for (let y = 0; y < yh; y++) {
      if (y >= height) {
        Y.copyWithin(y * yw, (y - 1) * yw, y * yw);
        continue;
      }
      let i = y * width * 3;
      let q = y * yw;
      for (let x = 0; x < width; x++, i += 3, q++)
        Y[q] = (19595 * samples[i] + 38470 * samples[i + 1] + 7471 * samples[i + 2] + 32768) >> 16;
      Y.fill(Y[q - 1], q, (y + 1) * yw);
    }
    planes.push({ data: Y, bw: mcusX * hmax, bh: mcusY * vmax, h: hmax, v: vmax, tq: 0 });
    const cw = mcusX * 8;
    const ch = mcusY * 8;
    const Cb = new Uint8Array(cw * ch);
    const Cr = new Uint8Array(cw * ch);
    // The sums of a cell's samples (up to 4 x 255) keep the products under 2^31.
    const shift = 16 + (hmax * vmax === 4 ? 2 : hmax * vmax === 2 ? 1 : 0);
    const half = (1 << (shift - 1)) + 128 * (1 << shift); // rounding, and the +128 offset
    for (let cy = 0; cy < ch; cy++) {
      const r0 = Math.min(height - 1, cy * vmax) * width;
      const r1 = Math.min(height - 1, cy * vmax + vmax - 1) * width;
      for (let cx = 0, q = cy * cw; cx < cw; cx++, q++) {
        const x0 = Math.min(width - 1, cx * hmax);
        const x1 = Math.min(width - 1, cx * hmax + hmax - 1);
        let i = (r0 + x0) * 3;
        let R = samples[i];
        let G = samples[i + 1];
        let B = samples[i + 2];
        if (hmax === 2) {
          i = (r0 + x1) * 3;
          R += samples[i];
          G += samples[i + 1];
          B += samples[i + 2];
        }
        if (vmax === 2) {
          i = (r1 + x0) * 3;
          const j = (r1 + x1) * 3;
          R += samples[i] + samples[j];
          G += samples[i + 1] + samples[j + 1];
          B += samples[i + 2] + samples[j + 2];
        }
        const b = (-11058 * R - 21710 * G + 32768 * B + half) >> shift;
        const r = (32768 * R - 27439 * G - 5329 * B + half) >> shift;
        Cb[q] = b > 255 ? 255 : b;
        Cr[q] = r > 255 ? 255 : r;
      }
    }
    planes.push(
      { data: Cb, bw: mcusX, bh: mcusY, h: 1, v: 1, tq: 1 },
      { data: Cr, bw: mcusX, bh: mcusY, h: 1, v: 1, tq: 1 },
    );
  } else for (let c = 0; c < components; c++) planes.push(padded((i) => samples[i * components + c], 1, 1, 0));

  // Transform and quantise every block, in scan order (MCU by MCU, each component's blocks left to right, top to bottom).
  const tmp = new Float64Array(64);
  const reciprocals = tables.map((t) => Float64Array.from(t, (q) => 1 / q));
  const blocksPerMcu = planes.reduce((n, p) => n + p.h * p.v, 0);
  const blocks = mcusX * mcusY * blocksPerMcu;
  const coef = new Int16Array(blocks * 64);
  /** Zigzag position of the last coefficient of each block that is not zero. */
  const last = new Uint8Array(blocks);
  let n = 0;
  for (let my = 0; my < mcusY; my++)
    for (let mx = 0; mx < mcusX; mx++)
      for (const p of planes) {
        const pw = p.bw * 8;
        const rq = reciprocals[p.tq];
        for (let v = 0; v < p.v; v++)
          for (let h = 0; h < p.h; h++, n++)
            last[n] = fdctQuant(p.data, (my * p.v + v) * 8 * pw + (mx * p.h + h) * 8, pw, tmp, rq, coef, n * 64);
      }
  planes.forEach((p) => (p.data = new Uint8Array(0)));

  // Pass 1: symbol frequencies per table (luminance 0, chrominance 1).
  const tablesN = components === 3 ? 2 : 1;
  const dcFreq = Array.from({ length: tablesN }, () => new Uint32Array(256));
  const acFreq = Array.from({ length: tablesN }, () => new Uint32Array(256));
  // Table and component of each block within an MCU.
  const order = new Uint8Array(blocksPerMcu);
  const comp = new Uint8Array(blocksPerMcu);
  let slots = 0;
  planes.forEach((p, ci) => {
    for (let k = 0; k < p.h * p.v; k++, slots++) {
      order[slots] = p.tq;
      comp[slots] = ci;
    }
  });
  const pred = new Int32Array(planes.length);
  for (let b = 0, slot = 0, off = 0; b < blocks; b++, off += 64) {
    const t = order[slot];
    const ci = comp[slot];
    if (++slot === blocksPerMcu) slot = 0;
    const dc = coef[off];
    dcFreq[t][category(dc - pred[ci])]++;
    pred[ci] = dc;
    const freq = acFreq[t];
    const end = last[b];
    let run = 0;
    for (let k = 1; k <= end; k++) {
      const v = coef[off + k];
      if (v === 0) {
        run++;
        continue;
      }
      while (run > 15) {
        freq[0xf0]++;
        run -= 16;
      }
      freq[(run << 4) | category(v)]++;
      run = 0;
    }
    if (end < 63) freq[0]++;
  }
  const dcT = dcFreq.map(huffmanTable);
  const acT = acFreq.map(huffmanTable);
  const dcC = dcT.map(codes);
  const acC = acT.map(codes);

  // Pass 2: the entropy-coded data.
  const bw = new BitWriter(coef.length >> 2);
  pred.fill(0);
  for (let b = 0, slot = 0, off = 0; b < blocks; b++, off += 64) {
    const t = order[slot];
    const ci = comp[slot];
    if (++slot === blocksPerMcu) slot = 0;
    const dc = coef[off];
    const diff = dc - pred[ci];
    pred[ci] = dc;
    bw.block(coef, off, last[b], diff, dcC[t], acC[t]);
  }
  const entropy = bw.finish();

  // Markers.
  const head: number[] = [0xff, 0xd8];
  const seg = (marker: number, body: number[]) =>
    head.push(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body);
  if (components === 4)
    seg(0xee, [0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, 0]); // Adobe, version 100, transform 0
  else seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 0, 0, 1, 0, 1, 0, 0]); // JFIF 1.02, no density, no thumbnail
  for (let t = 0; t < tables.length; t++) seg(0xdb, [t, ...tables[t]]);
  const sof = [8, height >> 8, height & 0xff, width >> 8, width & 0xff, components];
  planes.forEach((p, ci) => sof.push(ci + 1, (p.h << 4) | p.v, p.tq));
  seg(0xc0, sof);
  for (let t = 0; t < tablesN; t++) {
    seg(0xc4, [0x00 | t, ...dcT[t].bits, ...dcT[t].values]);
    seg(0xc4, [0x10 | t, ...acT[t].bits, ...acT[t].values]);
  }
  const sos: number[] = [components];
  planes.forEach((p, ci) => sos.push(ci + 1, (p.tq << 4) | p.tq));
  sos.push(0, 63, 0);
  seg(0xda, sos);
  const out = new Uint8Array(head.length + entropy.length + 2);
  out.set(head);
  out.set(entropy, head.length);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

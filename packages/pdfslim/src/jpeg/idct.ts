// The inverse DCT of one 8x8 block (ITU-T T.81 A.3.3), skipping the coefficients after the last one that is set.
import { ZIGZAG } from './types.js';

const K = (n: number) => Math.cos((n * Math.PI) / 16) / 2;
const K1 = K(1);
const K2 = K(2);
const K3 = K(3);
const K4 = K(4);
const K5 = K(5);
const K6 = K(6);
const K7 = K(7);

/** A sample from its value before the level shift, rounded half up and clamped. */
const sample = (v: number): number => (v <= -128 ? 0 : v >= 127 ? 255 : (v + 128.5) | 0);

/**
 * Dequantises one block (zigzag coefficients up to position `last`, zigzag table) and writes its 8x8 samples, level-shifted and
 * clamped, into `plane`. `t` is a work array of 64.
 */
export function idctBlock(
  z: Int16Array,
  off: number,
  last: number,
  q: Uint16Array,
  plane: Uint8Array,
  stride: number,
  p0: number,
  t: Float64Array,
): void {
  if (last === 0) {
    const v = sample(z[off] * q[0] * K4 * K4);
    for (let r = 0, o = p0; r < 8; r++, o += stride) plane.fill(v, o, o + 8);
    return;
  }
  t.fill(0);
  for (let k = 0; k <= last; k++) {
    const v = z[off + k];
    if (v !== 0) t[ZIGZAG[k]] = v * q[k];
  }
  for (let c = 0; c < 8; c++) {
    const f0 = t[c];
    const f1 = t[c + 8];
    const f2 = t[c + 16];
    const f3 = t[c + 24];
    const f4 = t[c + 32];
    const f5 = t[c + 40];
    const f6 = t[c + 48];
    const f7 = t[c + 56];
    if (f1 === 0 && f2 === 0 && f3 === 0 && f4 === 0 && f5 === 0 && f6 === 0 && f7 === 0) {
      const v = f0 * K4;
      t[c] = t[c + 8] = t[c + 16] = t[c + 24] = t[c + 32] = t[c + 40] = t[c + 48] = t[c + 56] = v;
      continue;
    }
    const a = K4 * (f0 + f4);
    const b = K4 * (f0 - f4);
    const g = K2 * f2 + K6 * f6;
    const h = K6 * f2 - K2 * f6;
    const o0 = K1 * f1 + K3 * f3 + K5 * f5 + K7 * f7;
    const o1 = K3 * f1 - K7 * f3 - K1 * f5 - K5 * f7;
    const o2 = K5 * f1 - K1 * f3 + K7 * f5 + K3 * f7;
    const o3 = K7 * f1 - K5 * f3 + K3 * f5 - K1 * f7;
    t[c] = a + g + o0;
    t[c + 56] = a + g - o0;
    t[c + 8] = b + h + o1;
    t[c + 48] = b + h - o1;
    t[c + 16] = b - h + o2;
    t[c + 40] = b - h - o2;
    t[c + 24] = a - g + o3;
    t[c + 32] = a - g - o3;
  }
  for (let r = 0, o = p0; r < 64; r += 8, o += stride) {
    const f1 = t[r + 1];
    const f2 = t[r + 2];
    const f3 = t[r + 3];
    const f5 = t[r + 5];
    const f6 = t[r + 6];
    const f7 = t[r + 7];
    const a = K4 * (t[r] + t[r + 4]);
    const b = K4 * (t[r] - t[r + 4]);
    const g = K2 * f2 + K6 * f6;
    const h = K6 * f2 - K2 * f6;
    const o0 = K1 * f1 + K3 * f3 + K5 * f5 + K7 * f7;
    const o1 = K3 * f1 - K7 * f3 - K1 * f5 - K5 * f7;
    const o2 = K5 * f1 - K1 * f3 + K7 * f5 + K3 * f7;
    const o3 = K7 * f1 - K5 * f3 + K3 * f5 - K1 * f7;
    plane[o] = sample(a + g + o0);
    plane[o + 7] = sample(a + g - o0);
    plane[o + 1] = sample(b + h + o1);
    plane[o + 6] = sample(b + h - o1);
    plane[o + 2] = sample(b - h + o2);
    plane[o + 5] = sample(b - h - o2);
    plane[o + 3] = sample(a - g + o3);
    plane[o + 4] = sample(a - g - o3);
  }
}

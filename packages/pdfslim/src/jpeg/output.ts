// The last stage of decoding: inverse DCT of every component, upsampling to the full size and the colour transform
// (JFIF 1.02 and Adobe Technical Note 5116).
import { JpegError, type DecodedJpeg, type Frame } from './types.js';
import { idctBlock } from './idct.js';

/**
 * Brings one component to the full width, a row at a time: sample centres line up (the component's sample i covers full-size samples
 * i*hmax/h ..), and values in between are interpolated linearly. Weights are kept in 1/256, which is exact for the usual factors
 * (1/4 and 3/4 at half size).
 */
class Upsampler {
  private readonly x0: Int32Array;
  private readonly wx: Int32Array;
  private readonly half: boolean;
  constructor(
    private readonly src: Uint8Array,
    private readonly stride: number,
    private readonly w: number,
    private readonly ht: number,
    private readonly sx: number,
    private readonly sy: number,
    private readonly W: number,
  ) {
    this.half = sx === 0.5 && sy === 0.5;
    this.x0 = new Int32Array(W);
    this.wx = new Int32Array(W);
    for (let x = 0; x < W; x++) {
      const p = Math.min(w - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      this.x0[x] = Math.floor(p);
      this.wx[x] = Math.round((p - this.x0[x]) * 256);
    }
  }

  row(y: number, out: Uint8Array): void {
    const { src, stride, w, W, x0, wx } = this;
    const p = Math.min(this.ht - 1, Math.max(0, (y + 0.5) * this.sy - 0.5));
    const r0 = Math.floor(p);
    const a = r0 * stride;
    const b = Math.min(this.ht - 1, r0 + 1) * stride;
    const wy = Math.round((p - r0) * 256);
    let x = 0;
    if (this.half) {
      // Two pixels per sample pair, with weights 3/4 and 1/4: sums of the two rows first, then across.
      const va = (256 - wy) >> 6;
      const vb = wy >> 6;
      let left = va * src[a] + vb * src[b];
      out[x++] = (left * 4 + 8) >> 4;
      for (let c = 1; c < w && x + 1 < W; c++, x += 2) {
        const right = va * src[a + c] + vb * src[b + c];
        out[x] = (3 * left + right + 8) >> 4;
        out[x + 1] = (left + 3 * right + 8) >> 4;
        left = right;
      }
    }
    for (; x < W; x++) {
      const c = x0[x];
      const d = c + 1 < w ? c + 1 : c;
      const top = src[a + c] * 256 + (src[a + d] - src[a + c]) * wx[x];
      const bottom = src[b + c] * 256 + (src[b + d] - src[b + c]) * wx[x];
      out[x] = (top * 256 + (bottom - top) * wy + 32768) >> 16;
    }
  }
}

// JFIF: R = Y + 1.402 (Cr - 128), G = Y - 0.344136 (Cb - 128) - 0.714136 (Cr - 128), B = Y + 1.772 (Cb - 128), as tables over the
// chroma sample. G has two terms, so its tables hold 20 fractional bits and are rounded after the sum.
const CR_R = Int32Array.from({ length: 256 }, (_, c) => Math.round(1.402 * (c - 128)));
const CB_B = Int32Array.from({ length: 256 }, (_, c) => Math.round(1.772 * (c - 128)));
const CB_G = Int32Array.from({ length: 256 }, (_, c) => Math.round(-0.344136 * (c - 128) * 1048576));
const CR_G = Int32Array.from({ length: 256 }, (_, c) => Math.round(-0.714136 * (c - 128) * 1048576) + 524288);

/** The inverse DCT of every component, then upsampling to the full size and the colour transform, row by row. */
export function finish(
  f: Frame,
  qt: (Uint16Array | undefined)[],
  adobe: number | undefined,
  wanted: 0 | 1 | undefined,
): DecodedJpeg {
  const n = f.comps.length as 1 | 3 | 4;
  const { width: W, height: H } = f;
  const work = new Float64Array(64);
  /** Gives the row `y` of a component at full width: a view of its plane, or its upsampled row. */
  const rows = f.comps.map((c): ((y: number) => Uint8Array) => {
    const q = qt[c.tq];
    if (!q) throw new JpegError('A component uses a quantisation table that was not defined.');
    const stride = c.bw * 8;
    const plane = new Uint8Array(stride * c.bh * 8);
    const bx = Math.ceil(c.w / 8);
    const by = Math.ceil(c.ht / 8);
    for (let y = 0; y < by; y++)
      for (let x = 0; x < bx; x++) {
        const b = y * c.bw + x;
        idctBlock(c.coef, b * 64, c.last[b], q, plane, stride, (y * stride + x) * 8, work);
      }
    c.coef = new Int16Array(0); // release the coefficients before the next plane
    if (c.h === f.hmax && c.v === f.vmax) return (y) => plane.subarray(y * stride, y * stride + W);
    const up = new Upsampler(plane, stride, c.w, c.ht, c.h / f.hmax, c.v / f.vmax, W);
    const row = new Uint8Array(W);
    return (y) => {
      up.row(y, row);
      return row;
    };
  });
  // Adobe's flag wins; without it, the caller's (PDF /ColorTransform) or the default.
  const transform: 0 | 1 = n === 1 ? 0 : adobe !== undefined ? (adobe ? 1 : 0) : (wanted ?? (n === 3 ? 1 : 0));
  const out = new Uint8Array(W * H * n);
  for (let y = 0, o = y; y < H; y++) {
    const line = rows.map((r) => r(y));
    if (n === 1) {
      out.set(line[0], o);
      o += W;
    } else if (!transform) {
      for (let x = 0; x < W; x++) for (let c = 0; c < n; c++) out[o++] = line[c][x];
    } else {
      // YCCK: the same on the first three, which then hold 255 - C, 255 - M, 255 - Y; K is kept.
      const [Y, Cb, Cr, K] = line;
      const flip = n === 4 ? 255 : 0;
      for (let x = 0; x < W; x++) {
        const l = Y[x];
        const cb = Cb[x];
        const cr = Cr[x];
        const r = l + CR_R[cr];
        const g = l + ((CB_G[cb] + CR_G[cr]) >> 20);
        const b = l + CB_B[cb];
        out[o] = flip ^ (r < 0 ? 0 : r > 255 ? 255 : r);
        out[o + 1] = flip ^ (g < 0 ? 0 : g > 255 ? 255 : g);
        out[o + 2] = flip ^ (b < 0 ? 0 : b > 255 ? 255 : b);
        if (n === 4) out[o + 3] = K[x];
        o += n;
      }
    }
  }
  return { width: W, height: H, components: n, samples: out, transform, progressive: f.progressive };
}

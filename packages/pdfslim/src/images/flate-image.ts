// ISO 32000-2:2020 §7.4.4.4 (Flate with PNG predictors). Encodes 8-bit samples as Flate data, plain or predicted, and tells
// photographic pictures from graphics and scans.
import { encodeFlate } from '../pdf/filters/index.js';
import { PdfDict } from '../pdf/objects.js';

/** PNG-predicts 8-bit rows of `stride` bytes (`bpp` bytes per pixel), choosing per row the filter with the smallest sum of absolute values. */
function pngPredict(data: Uint8Array, stride: number, rows: number, bpp: number): Uint8Array {
  const out = new Uint8Array((stride + 1) * rows);
  const cand: Uint8Array[] = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  const zero = new Uint8Array(stride);
  for (let r = 0; r < rows; r++) {
    const cur = data.subarray(r * stride, (r + 1) * stride);
    const up = r > 0 ? data.subarray((r - 1) * stride, r * stride) : zero;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = up[i];
      const c = i >= bpp ? up[i - bpp] : 0;
      const x = cur[i];
      cand[0][i] = x;
      cand[1][i] = (x - a) & 255;
      cand[2][i] = (x - b) & 255;
      cand[3][i] = (x - ((a + b) >> 1)) & 255;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      cand[4][i] = (x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
    }
    let best = 0;
    let bestCost = Infinity;
    for (let f = 0; f < 5; f++) {
      let cost = 0;
      const v = cand[f];
      for (let i = 0; i < stride; i++) cost += v[i] < 128 ? v[i] : 256 - v[i];
      if (cost < bestCost) {
        bestCost = cost;
        best = f;
      }
    }
    out[r * (stride + 1)] = best;
    out.set(cand[best], r * (stride + 1) + 1);
  }
  return out;
}

export interface FlateImage {
  data: Uint8Array;
  /** The /DecodeParms entries when a predictor was used. */
  parms?: PdfDict;
}

/** Flate data for 8-bit samples (w×h×n): plain, or with the PNG predictor when that is smaller. Very large images skip the predictor trial. */
export function flateSamples(samples: Uint8Array, w: number, h: number, n: number): FlateImage {
  const plain = encodeFlate(samples);
  if (samples.length > 40_000_000 || w * n < 2) return { data: plain };
  const predicted = encodeFlate(pngPredict(samples, w * n, h, n));
  if (predicted.length >= plain.length) return { data: plain };
  return { data: predicted, parms: new PdfDict({ Predictor: 15, Colors: n, BitsPerComponent: 8, Columns: w }) };
}

/**
 * Does a Gray or RGB image look like continuous-tone content (a photograph, or a scan whose paper and ink are noisy), worth a lossy
 * JPEG? Looks at up to about 16k sampled pixels by their exact colours: flat graphics (logos, screenshots, charts, clean renderings)
 * repeat a few colours (the 16 most frequent cover 85% or more) and have to stay lossless; so does content that is all sharp edges.
 */
export function looksPhotographic(samples: Uint8Array, w: number, h: number, n: number): boolean {
  if (n !== 1 && n !== 3) return false;
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 16384)));
  const hist = new Map<number, number>();
  let total = 0;
  let sharp = 0;
  let pairs = 0;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const o = (y * w + x) * n;
      const key = n === 1 ? samples[o] : (samples[o] << 16) | (samples[o + 1] << 8) | samples[o + 2];
      hist.set(key, (hist.get(key) ?? 0) + 1);
      total++;
      if (x + 1 < w) {
        let d = 0;
        for (let c = 0; c < n; c++) d = Math.max(d, Math.abs(samples[o + c] - samples[o + n + c]));
        pairs++;
        if (d > 48) sharp++;
      }
    }
  }
  if (total < 64) return false;
  const counts = [...hist.values()].sort((a, b) => b - a);
  let top = 0;
  for (let i = 0; i < Math.min(16, counts.length); i++) top += counts[i];
  return top / total < 0.85 && (pairs ? sharp / pairs : 0) < 0.3;
}

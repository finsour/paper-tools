// Cutting a signature or stamp out of a photo: ink on a clear background, cropped to the ink.
import { defaultSpeck, removeSpecks } from './bitmap.js';
import { ScanError } from './errors.js';
import { evenLight } from './light.js';
import { checkRaster, lumaOf, percentile } from './raster.js';
import type { Bitmap, InkOptions, Raster } from './types.js';

const FLAT_INKS = { black: [17, 17, 17], blue: [16, 48, 160] } as const;
/** Half the width of the ramp from clear to solid around the threshold; keeps the edges of strokes smooth. */
const SOFT = 14;
/** The threshold stays this far below the paper, or the noise of an empty page would count as ink. */
const MIN_CONTRAST = 40;

/** Otsu's threshold: the level that best splits the histogram into two classes. */
function otsu(histogram: Uint32Array, total: number): number {
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * histogram[v];
  let count = 0;
  let below = 0;
  let best = -1;
  let first = 0;
  let last = 0;
  for (let t = 0; t < 255; t++) {
    count += histogram[t];
    below += t * histogram[t];
    if (!count || count === total) continue;
    const difference = below / count - (sum - below) / (total - count);
    const variance = count * (total - count) * difference * difference;
    // Empty levels between ink and paper give a flat maximum: take its middle.
    if (variance > best * (1 + 1e-9)) {
      best = variance;
      first = last = t;
    } else if (variance >= best * (1 - 1e-9)) last = t;
  }
  return (first + last) / 2;
}

function thresholdOf(gray: Uint8Array): number {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) histogram[gray[i]]++;
  const paper = percentile(histogram, gray.length, 0.9);
  return Math.min(otsu(histogram, gray.length), paper - MIN_CONTRAST);
}

/** The pixels that are at least partly ink, without specks. */
function inkMask(gray: Uint8Array, width: number, height: number, threshold: number): Bitmap {
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(stride * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (gray[i] < threshold + SOFT) data[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  const mask = { width, height, data };
  removeSpecks(mask, 2 * defaultSpeck(width, height));
  return mask;
}

function crop(image: Raster, left: number, top: number, width: number, height: number): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = ((top + y) * image.width + left) * 4;
    data.set(image.data.subarray(from, from + width * 4), y * width * 4);
  }
  return { width, height, data };
}

/**
 * A signature or stamp from a photo as ink on a transparent background, cropped to the ink plus a margin. Shadows are
 * evened out first. Throws `ScanError` 'no-ink' when there is nothing dark enough.
 */
export function cutOutInk(image: Raster, options: InkOptions = {}): Raster {
  checkRaster(image);
  const { width, height } = image;
  const lit = evenLight(image);
  const gray = lumaOf(lit);
  const threshold = options.threshold ?? thresholdOf(gray);
  const mask = inkMask(gray, width, height, threshold);
  const flat = options.ink === 'black' || options.ink === 'blue' ? FLAT_INKS[options.ink] : undefined;
  const out: Raster = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const stride = Math.ceil(width / 8);
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (!(mask.data[y * stride + (x >> 3)] & (0x80 >> (x & 7)))) continue;
      const alpha = Math.min(1, (threshold + SOFT - gray[i]) / (2 * SOFT));
      for (let c = 0; c < 3; c++) {
        // Takes the paper's white out of the mixed colour of an edge pixel, so strokes get no light rim.
        out.data[i * 4 + c] = flat ? flat[c] : 255 - (255 - lit.data[i * 4 + c]) / alpha;
      }
      out.data[i * 4 + 3] = Math.round(alpha * 255);
      // Very faint pixels do not widen the crop.
      if (alpha <= 0.3) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) {
    throw new ScanError('no-ink', 'No ink found. Use dark ink on light paper, well lit, and crop to the paper.');
  }
  const margin = Math.round(Math.max(right - left, bottom - top) * (options.margin ?? 0.04));
  const x0 = Math.max(0, left - margin);
  const y0 = Math.max(0, top - margin);
  return crop(out, x0, y0, Math.min(width, right + margin + 1) - x0, Math.min(height, bottom + margin + 1) - y0);
}

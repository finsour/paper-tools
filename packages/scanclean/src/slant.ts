// The slant of the text lines (projection profile: the ink of a row, sheared by a trial angle, lines up best at the
// slant of the lines) and rotation by bilinear interpolation.
import { binarize } from './bitmap.js';
import { ScanError } from './errors.js';
import { checkRaster, checkSize, lumaOf } from './raster.js';
import type { Raster } from './types.js';

/** The widest slant looked for, in degrees. */
const MAX_SLANT = 5;
const COARSE_STEP = 0.2;
const FINE_STEP = 0.02;
/** The best angle's profile must be this much sharper than the typical angle's, or there are no clear lines. */
const MIN_PEAK = 4;
const MIN_INK = 0.002;
const MAX_INK = 0.4;
/** Larger pictures are shrunk to about this many pixels on the longer side before measuring. */
const MEASURE_SIDE = 1600;

/** The picture shrunk by a whole factor, each pixel the average of a block. */
function shrink(gray: Uint8Array, width: number, height: number, factor: number) {
  const w = Math.floor(width / factor);
  const h = Math.floor(height / factor);
  const out = new Uint8Array(w * h);
  const sums = new Uint32Array(w);
  for (let y = 0; y < h; y++) {
    sums.fill(0);
    for (let row = y * factor; row < (y + 1) * factor; row++) {
      for (let x = 0, i = row * width; x < w; x++) {
        for (let k = 0; k < factor; k++) sums[x] += gray[i++];
      }
    }
    for (let x = 0; x < w; x++) out[y * w + x] = sums[x] / (factor * factor);
  }
  return { gray: out, width: w, height: h };
}

/** The centres of the ink pixels, relative to the centre of the picture. */
function inkPoints(gray: Uint8Array, width: number, height: number) {
  const { data } = binarize(gray, width, height);
  const stride = Math.ceil(width / 8);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    for (let bit = 0; bit < 8; bit++) {
      if (!(data[i] & (0x80 >> bit))) continue;
      xs.push((i % stride) * 8 + bit - width / 2);
      ys.push(Math.floor(i / stride) - height / 2);
    }
  }
  return { xs, ys };
}

/** Sum of squared steps between neighbouring bins. */
function sharpness(bins: Float64Array): number {
  let sum = 0;
  for (let i = 1; i < bins.length; i++) sum += (bins[i] - bins[i - 1]) ** 2;
  return sum;
}

/** The slant of a grey picture's text lines; see `measureSlant`. */
export function slantOfGray(gray: Uint8Array, width: number, height: number): number {
  const factor = Math.ceil(Math.max(width, height) / MEASURE_SIDE);
  const small = factor > 1 ? shrink(gray, width, height, factor) : { gray, width, height };
  const { width: w, height: h } = small;
  if (w < 32 || h < 32) return 0;
  const { xs, ys } = inkPoints(small.gray, w, h);
  if (xs.length < MIN_INK * w * h || xs.length > MAX_INK * w * h) return 0;

  const margin = Math.ceil((w / 2) * Math.tan((MAX_SLANT * Math.PI) / 180)) + 2;
  const bins = new Float64Array(h + 2 * margin);
  /** How sharp the row profile of the ink is when the rows are sheared by the given angle. */
  const scoreAt = (degrees: number): number => {
    const t = Math.tan((degrees * Math.PI) / 180);
    bins.fill(0);
    for (let i = 0; i < xs.length; i++) {
      // Each pixel is shared between the two bins it falls between, so no angle is favoured by rounding.
      const at = ys[i] - xs[i] * t + h / 2 + margin;
      const bin = Math.floor(at);
      bins[bin] += 1 - (at - bin);
      bins[bin + 1] += at - bin;
    }
    return sharpness(bins);
  };

  let best = 0;
  let bestScore = 0;
  const tryAngle = (degrees: number) => {
    const score = scoreAt(degrees);
    if (score > bestScore) {
      bestScore = score;
      best = degrees;
    }
    return score;
  };
  const steps = Math.round(MAX_SLANT / COARSE_STEP);
  const coarse = Array.from({ length: 2 * steps + 1 }, (_, i) => tryAngle((i - steps) * COARSE_STEP));
  const typical = coarse.sort((a, b) => a - b)[steps];
  // A best angle at the edge of the range means that the real slant lies outside it.
  if (!typical || Math.abs(best) > MAX_SLANT - COARSE_STEP / 2) return 0;
  if (bestScore < MIN_PEAK * typical) return 0;
  const centre = best;
  const fine = Math.round(COARSE_STEP / FINE_STEP);
  for (let i = -fine; i <= fine; i++) tryAngle(centre + i * FINE_STEP);
  return Math.round(best * 100) / 100;
}

/**
 * The slant of the text lines in degrees, up to 5 either way. Positive when the lines fall to the right (the page is
 * turned clockwise), so `rotate(image, -measureSlant(image))` makes them level. 0 when there are no clear lines.
 */
export function measureSlant(image: Raster): number {
  checkRaster(image);
  return slantOfGray(lumaOf(image), image.width, image.height);
}

/** Rotates interleaved pixels of `channels` bytes clockwise; what the picture does not cover is filled with 255. */
export function rotatePixels<T extends Uint8Array | Uint8ClampedArray>(
  data: T,
  width: number,
  height: number,
  channels: number,
  degrees: number,
): { data: T; width: number; height: number } {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const w = Math.ceil(width * Math.abs(cos) + height * Math.abs(sin) - 1e-6);
  const h = Math.ceil(width * Math.abs(sin) + height * Math.abs(cos) - 1e-6);
  checkSize(w, h);
  const out = new (data.constructor as new (length: number) => T)(w * h * channels);
  const stride = width * channels;
  const at = (x: number, y: number, c: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 255 : data[y * stride + x * channels + c];
  let o = 0;
  for (let y = 0; y < h; y++) {
    // Where the first pixel of the row comes from; each step to the right moves by (cos, -sin) in the source.
    const dx = 0.5 - w / 2;
    const dy = y + 0.5 - h / 2;
    let u = cos * dx + sin * dy + width / 2 - 0.5;
    let v = cos * dy - sin * dx + height / 2 - 0.5;
    for (let x = 0; x < w; x++, u += cos, v -= sin) {
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      const inside = x0 >= 0 && y0 >= 0 && x0 + 1 < width && y0 + 1 < height;
      const i = y0 * stride + x0 * channels;
      for (let c = 0; c < channels; c++, o++) {
        const p00 = inside ? data[i + c] : at(x0, y0, c);
        const p10 = inside ? data[i + channels + c] : at(x0 + 1, y0, c);
        const p01 = inside ? data[i + stride + c] : at(x0, y0 + 1, c);
        const p11 = inside ? data[i + stride + channels + c] : at(x0 + 1, y0 + 1, c);
        const top = p00 + (p10 - p00) * fx;
        const bottom = p01 + (p11 - p01) * fx;
        out[o] = (top + (bottom - top) * fy + 0.5) | 0;
      }
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * The picture turned about its centre, clockwise for positive degrees. It grows so that nothing is cut off, and the
 * new corners are white. Returns `image` itself for whole turns.
 */
export function rotate(image: Raster, degrees: number): Raster {
  checkRaster(image);
  if (!Number.isFinite(degrees)) throw new ScanError('invalid-input', `The angle must be a number, got ${degrees}.`);
  if (degrees % 360 === 0) return image;
  return rotatePixels(image.data, image.width, image.height, 4, degrees);
}

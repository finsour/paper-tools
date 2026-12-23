/** The 1-bit page every encoder takes, and the conversion from grey or RGBA pixels (Otsu threshold). */
import { BitmapError } from './errors.js';

/** 1 bit per pixel, most significant bit first, rows padded to whole bytes, 1 = black. */
export interface Bitmap {
  width: number;
  height: number;
  data: Uint8Array;
}

/** 1 byte (grey) or 4 bytes (RGBA) a pixel; an ImageData fits. */
export interface PixelInput {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

const MAX_SIDE = 65535;
const MAX_PIXELS = 2 ** 28;

export const bytesPerRow = (width: number): number => (width + 7) >> 3;

/** Keeps the pixels of the last byte of a row; the bits past the width may hold anything. */
export const lastByteMask = (width: number): number => (0xff << (-width & 7)) & 0xff;

function checkSize(image: { width: number; height: number; data: unknown } | null | undefined): void {
  if (!image || typeof image !== 'object') {
    throw new BitmapError('invalid-input', 'Expected an object with width, height and data.');
  }
  const { width, height } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new BitmapError('invalid-input', `Width and height must be whole numbers from 1, got ${width} x ${height}.`);
  }
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new BitmapError(
      'too-large',
      `${width} x ${height} is over the limit of ${MAX_SIDE} a side and ${MAX_PIXELS} pixels. Scale the page down.`,
    );
  }
}

export function checkBitmap(bitmap: Bitmap): void {
  checkSize(bitmap);
  const expected = bytesPerRow(bitmap.width) * bitmap.height;
  if (!(bitmap.data instanceof Uint8Array) || bitmap.data.length !== expected) {
    throw new BitmapError(
      'invalid-input',
      `A ${bitmap.width} x ${bitmap.height} bitmap needs a Uint8Array of ${expected} bytes (1 bit a pixel, ` +
        'rows padded to whole bytes). For grey or RGBA pixels call toBitmap() first.',
    );
  }
}

function toGrey({ width, height, data }: PixelInput): Uint8Array | Uint8ClampedArray {
  const pixels = width * height;
  const isBytes = data instanceof Uint8Array || data instanceof Uint8ClampedArray;
  if (isBytes && data.length === pixels) return data;
  if (!isBytes || data.length !== pixels * 4) {
    throw new BitmapError(
      'invalid-input',
      `data must be a Uint8Array or Uint8ClampedArray of ${pixels} bytes (grey) or ${pixels * 4} bytes (RGBA).`,
    );
  }
  const grey = new Uint8Array(pixels);
  for (let i = 0, j = 0; i < pixels; i++, j += 4) {
    const luma = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
    const alpha = data[j + 3];
    grey[i] = alpha === 255 ? luma : Math.round((luma * alpha + 255 * (255 - alpha)) / 255);
  }
  return grey;
}

/** Otsu's method: the split with the largest variance between the dark and the light class. */
function otsuThreshold(grey: Uint8Array | Uint8ClampedArray): number {
  const histogram = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < grey.length; i++) {
    histogram[grey[i]]++;
    sum += grey[i];
  }
  let count = 0;
  let darkSum = 0;
  let best = 0;
  let first = 127;
  let last = 127;
  for (let level = 0; level < 255; level++) {
    count += histogram[level];
    darkSum += level * histogram[level];
    if (count === 0 || count === grey.length) continue;
    const difference = darkSum / count - (sum - darkSum) / (grey.length - count);
    const variance = count * (grey.length - count) * difference * difference;
    if (variance > best) {
      best = variance;
      first = last = level;
    } else if (variance === best) {
      last = level;
    }
  }
  // The middle of the best range, so that a pure black and white input is split half way.
  return ((first + last) >> 1) + 1;
}

/** Pixels darker than the threshold become black. */
export function toBitmap(image: PixelInput, options: { threshold?: number | 'auto' } = {}): Bitmap {
  checkSize(image);
  const { threshold = 'auto' } = options;
  if (threshold !== 'auto' && !Number.isFinite(threshold)) {
    throw new BitmapError('invalid-input', `threshold must be a number or 'auto', got ${String(threshold)}.`);
  }
  const grey = toGrey(image);
  const limit = threshold === 'auto' ? otsuThreshold(grey) : threshold;
  const { width, height } = image;
  const stride = bytesPerRow(width);
  const data = new Uint8Array(stride * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (grey[i] < limit) data[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return { width, height, data };
}

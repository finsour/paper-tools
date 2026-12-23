// Input checks and the small pixel helpers that several steps share.
import { ScanError } from './errors.js';
import type { Raster } from './types.js';

export const MAX_PIXELS = 100_000_000;

export function checkSize(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new ScanError(
      'invalid-input',
      `Width and height must be whole numbers of at least 1, got ${width}x${height}.`,
    );
  }
  if (width * height > MAX_PIXELS) {
    throw new ScanError('too-large', `${width}x${height} is over ${MAX_PIXELS / 1e6} megapixels. Scale it down first.`);
  }
}

export function checkRaster(image: Raster): void {
  checkSize(image?.width, image?.height);
  const expected = image.width * image.height * 4;
  if (image.data?.length !== expected) {
    throw new ScanError('invalid-input', `RGBA data must be ${expected} bytes long, got ${image.data?.length}.`);
  }
}

/** Grey levels (0 black, 255 white) of RGBA pixels. */
export function lumaOf({ width, height, data }: Raster): Uint8Array {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return gray;
}

export function grayToRaster(gray: Uint8Array, width: number, height: number): Raster {
  const data = new Uint8ClampedArray(gray.length * 4);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    data[p] = data[p + 1] = data[p + 2] = gray[i];
    data[p + 3] = 255;
  }
  return { width, height, data };
}

/** The value below which the share `fraction` (0..1) of the values counted in `histogram` lies. */
export function percentile(histogram: ArrayLike<number>, count: number, fraction: number): number {
  const goal = count * fraction;
  let seen = 0;
  for (let value = 0; value < histogram.length; value++) {
    seen += histogram[value];
    if (seen > goal) return value;
  }
  return histogram.length - 1;
}

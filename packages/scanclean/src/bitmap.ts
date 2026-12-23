// Black and white: Sauvola's adaptive threshold (mean and deviation of a sliding window) and removal of specks.
import { ScanError } from './errors.js';
import { checkRaster, checkSize, grayToRaster, lumaOf, percentile } from './raster.js';
import type { Bitmap, BwOptions, Raster } from './types.js';

/** Sauvola's dynamic range of the standard deviation for 8-bit pictures. */
const DEVIATION_RANGE = 128;
/** Keeps the column sums of squares within 32 bits. */
const MAX_WINDOW = 4001;
/**
 * Inside a large black area the window shows no contrast and Sauvola alone would leave it hollow, so pixels this far
 * below the paper (share of its level, or absolute) are black in any case.
 */
const SOLID_SHARE = 0.3;
const SOLID_LEVEL = 40;

function solidLevel(gray: Uint8Array): number {
  const bins = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) bins[gray[i]]++;
  return Math.max(SOLID_LEVEL, percentile(bins, gray.length, 0.9) * SOLID_SHARE);
}

function sauvola(gray: Uint8Array, width: number, height: number, window: number, k: number): Bitmap {
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(stride * height);
  const half = Math.min(MAX_WINDOW, Math.max(3, Math.round(window))) >> 1;
  const solid = solidLevel(gray);
  // Sums of the values and of their squares in each column, over the rows of the window.
  const sums = new Int32Array(width);
  const squares = new Int32Array(width);
  const addRow = (y: number, sign: 1 | -1) => {
    for (let x = 0, i = y * width; x < width; x++, i++) {
      sums[x] += sign * gray[i];
      squares[x] += sign * gray[i] * gray[i];
    }
  };
  for (let y = 0; y < Math.min(half, height); y++) addRow(y, 1);
  for (let y = 0; y < height; y++) {
    if (y + half < height) addRow(y + half, 1);
    if (y > half) addRow(y - half - 1, -1);
    const rows = Math.min(height, y + half + 1) - Math.max(0, y - half);
    let sum = 0;
    let square = 0;
    for (let x = 0; x < Math.min(half, width); x++) {
      sum += sums[x];
      square += squares[x];
    }
    for (let x = 0, i = y * width; x < width; x++, i++) {
      if (x + half < width) {
        sum += sums[x + half];
        square += squares[x + half];
      }
      if (x > half) {
        sum -= sums[x - half - 1];
        square -= squares[x - half - 1];
      }
      const n = rows * (Math.min(width, x + half + 1) - Math.max(0, x - half));
      const mean = sum / n;
      const deviation = Math.sqrt(Math.max(0, square / n - mean * mean));
      if (gray[i] <= solid || gray[i] < mean * (1 + k * (deviation / DEVIATION_RANGE - 1))) {
        data[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return { width, height, data };
}

/** Clears every group of touching black pixels (8 neighbours) that has fewer than `minPixels`. Changes `bitmap`. */
export function removeSpecks({ width, height, data }: Bitmap, minPixels: number): void {
  if (minPixels <= 1) return;
  const stride = Math.ceil(width / 8);
  // Union-find over horizontal runs of black pixels.
  const rowOf: number[] = [];
  const start: number[] = [];
  const end: number[] = [];
  const parent: number[] = [];
  const area: number[] = [];
  const find = (run: number): number => {
    while (parent[run] !== run) run = parent[run] = parent[parent[run]];
    return run;
  };
  const isBlack = (row: number, x: number) => data[row + (x >> 3)] & (0x80 >> (x & 7));
  let above = 0;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const first = start.length;
    for (let x = 0; x < width; x++) {
      if (!data[row + (x >> 3)]) {
        x |= 7;
        continue;
      }
      if (!isBlack(row, x)) continue;
      const run = start.length;
      start.push(x);
      while (x + 1 < width && isBlack(row, x + 1)) x++;
      end.push(x + 1);
      rowOf.push(y);
      parent.push(run);
      area.push(end[run] - start[run]);
      // Runs of the row above that end left of this one cannot touch a later one either.
      while (above < first && end[above] < start[run]) above++;
      for (let other = above; other < first && start[other] <= end[run]; other++) {
        if (rowOf[other] !== y - 1) continue;
        const a = find(other);
        const b = find(run);
        if (a === b) continue;
        parent[a] = b;
        area[b] += area[a];
      }
    }
    above = first;
  }
  for (let run = 0; run < start.length; run++) {
    if (area[find(run)] >= minPixels) continue;
    const row = rowOf[run] * stride;
    for (let x = start[run]; x < end[run]; x++) data[row + (x >> 3)] &= ~(0x80 >> (x & 7));
  }
}

export function defaultSpeck(width: number, height: number): number {
  return Math.floor(1.5 * (Math.min(width, height) / 1000) ** 2) + 1;
}

export function binarize(gray: Uint8Array, width: number, height: number, options: BwOptions = {}): Bitmap {
  const window = options.window ?? Math.max(15, Math.round(Math.min(width, height) / 40));
  const bitmap = sauvola(gray, width, height, window, options.k ?? 0.34);
  removeSpecks(bitmap, options.speck ?? defaultSpeck(width, height));
  return bitmap;
}

/** The page in black and white, with an adaptive threshold, so that uneven light does less harm. */
export function toBlackAndWhite(image: Raster, options?: BwOptions): Bitmap {
  checkRaster(image);
  return binarize(lumaOf(image), image.width, image.height, options);
}

/** Black and white RGBA pixels of a bitmap, for showing it or saving it. */
export function bitmapToRaster(bitmap: Bitmap): Raster {
  checkSize(bitmap?.width, bitmap?.height);
  const { width, height, data } = bitmap;
  const stride = Math.ceil(width / 8);
  if (data?.length !== stride * height) {
    throw new ScanError('invalid-input', `Bitmap data must be ${stride * height} bytes long, got ${data?.length}.`);
  }
  const gray = new Uint8Array(width * height);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      gray[i] = data[y * stride + (x >> 3)] & (0x80 >> (x & 7)) ? 0 : 255;
    }
  }
  return grayToRaster(gray, width, height);
}

// The colour and grey looks: a tone curve that makes the paper white and the ink dark.
import { lumaOf, percentile } from './raster.js';
import type { Raster } from './types.js';

/** Paper is most of a page, so this high percentile is its level. */
const PAPER_FRACTION = 0.9;
/** The darkest share of the pixels becomes black. */
const BLACK_FRACTION = 0.005;
/** The least paper level assumed, so that a black picture stays black. */
const MIN_WHITE = 64;

interface Curve {
  /** Share of the paper level that already becomes white. */
  white: number;
  /** How much of an S shape is mixed into the straight line: more gives deeper ink and cleaner paper. */
  contrast: number;
}

const GRAY_CURVE: Curve = { white: 0.92, contrast: 0.35 };
const COLOR_CURVE: Curve = { white: 0.96, contrast: 0.2 };

function histogramOf(data: ArrayLike<number>, stride: number, offset: number): { bins: Uint32Array; count: number } {
  const bins = new Uint32Array(256);
  // A sample is enough for the levels of a large picture.
  const step = data.length / stride > 400_000 ? 3 * stride : stride;
  let count = 0;
  for (let i = offset; i < data.length; i += step, count++) bins[data[i]]++;
  return { bins, count };
}

function levelOf(data: ArrayLike<number>, fraction: number, stride = 1, offset = 0): number {
  const { bins, count } = histogramOf(data, stride, offset);
  return percentile(bins, count, fraction);
}

function lookupTable(black: number, white: number, contrast: number): Uint8Array {
  return Uint8Array.from({ length: 256 }, (_, v) => {
    const t = Math.min(1, Math.max(0, (v - black) / (white - black)));
    return Math.round(255 * (t + contrast * (t * t * (3 - 2 * t) - t)));
  });
}

/** Black is never set above half of white: a page without ink must not turn its paper dark. */
function blackPoint(gray: Uint8Array, white: number): number {
  return Math.min(levelOf(gray, BLACK_FRACTION), white / 2);
}

export function grayLook(gray: Uint8Array): Uint8Array {
  const white = Math.max(MIN_WHITE, levelOf(gray, PAPER_FRACTION) * GRAY_CURVE.white);
  const table = lookupTable(blackPoint(gray, white), white, GRAY_CURVE.contrast);
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = table[gray[i]];
  return out;
}

export function colorLook(image: Raster): Raster {
  const paper = [0, 1, 2].map((channel) => levelOf(image.data, PAPER_FRACTION, 4, channel));
  const brightest = Math.max(...paper);
  // Each channel has its own white point (white balance); the limit keeps a colourful page from being shifted far.
  const whites = paper.map((level) => Math.max(MIN_WHITE, Math.max(level, brightest * 0.75) * COLOR_CURVE.white));
  const black = blackPoint(lumaOf(image), Math.min(...whites));
  const [r, g, b] = whites.map((white) => lookupTable(black, white, COLOR_CURVE.contrast));
  const data = new Uint8ClampedArray(image.data.length);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = r[image.data[p]];
    data[p + 1] = g[image.data[p + 1]];
    data[p + 2] = b[image.data[p + 2]];
    data[p + 3] = image.data[p + 3];
  }
  return { width: image.width, height: image.height, data };
}

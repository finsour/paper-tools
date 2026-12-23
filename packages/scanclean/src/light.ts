// Evening out the light of a photographed page. The paper's colour is measured in a grid of cells (text covers only a
// small part of a cell), smoothed, and every pixel is divided by the colour of the paper around it.
import { checkRaster, percentile } from './raster.js';
import type { Raster } from './types.js';

/** About this many cells along the shorter side of the page. */
const CELLS = 32;
const MIN_CELL = 24;
/** Smaller pictures have no room for a grid. */
const MIN_SIDE = 64;
/** The share of a cell's pixels that are darker than its paper. */
const PAPER_FRACTION = 0.8;
/** A cell darker than this share of the page's paper is a picture or a dark band, not a shadow. */
const DARK_SHARE = 0.4;
/** A cell whose tint differs this much from the usual one is a coloured area (stamp, box, photo), not tinted light. */
const OTHER_TINT = 0.22;
/** The light is even when the darker cells have at least this share of the brighter cells' level ... */
const EVEN_SHARE = 0.88;
/** ... and the tint of the paper varies less than this. */
const EVEN_TINT = 0.08;
/** Paper becomes white from this share of its level on, which also hides camera noise in the dark parts. */
const WHITE_SHARE = 0.93;
/** Below this paper level there is no lit paper to measure. */
const MIN_PAPER = 40;

/** One value per grid cell, row by row. */
type Grid = Float32Array;

/** How to brighten a page: a factor for each grid cell, for the grey picture and for each colour channel. */
export interface Lighting {
  cols: number;
  rows: number;
  gray: Grid;
  color: [Grid, Grid, Grid];
}

/** The paper level of every cell: luma, then red, green and blue of the pixels at that luma. */
function measureCells(image: Raster, cols: number, rows: number): Grid[] {
  const { width, height, data } = image;
  const levels = Array.from({ length: 4 }, () => new Float32Array(cols * rows));
  const count = new Uint32Array(256);
  const sums = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  // A sample of the pixels is enough for large cells.
  const step = Math.min(width / cols, height / rows) >= 48 ? 2 : 1;
  for (let row = 0; row < rows; row++) {
    const y1 = Math.floor(((row + 1) * height) / rows);
    for (let col = 0; col < cols; col++) {
      const x0 = Math.floor((col * width) / cols);
      const x1 = Math.floor(((col + 1) * width) / cols);
      count.fill(0);
      for (const sum of sums) sum.fill(0);
      let total = 0;
      for (let y = Math.floor((row * height) / rows); y < y1; y += step) {
        for (let x = x0; x < x1; x += step, total++) {
          const p = (y * width + x) * 4;
          const luma = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
          count[luma]++;
          sums[0][luma] += data[p];
          sums[1][luma] += data[p + 1];
          sums[2][luma] += data[p + 2];
        }
      }
      const paper = percentile(count, total, PAPER_FRACTION);
      let near = 0;
      const rgb = [0, 0, 0];
      for (let v = Math.max(0, paper - 6); v <= Math.min(255, paper + 6); v++) {
        near += count[v];
        for (let c = 0; c < 3; c++) rgb[c] += sums[c][v];
      }
      const cell = row * cols + col;
      levels[0][cell] = paper;
      for (let c = 0; c < 3; c++) levels[c + 1][cell] = rgb[c] / near;
    }
  }
  return levels;
}

function quantiles(values: number[], ...fractions: number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return fractions.map((f) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * f))]);
}

/** Which cells show paper, and whether the light on them is already even. */
function judgeCells([luma, ...rgb]: Grid[]): { paper: Uint8Array; even: boolean } {
  const [bright] = quantiles(Array.from(luma), 0.9);
  const paper = Uint8Array.from(luma, (v) => (v >= Math.max(MIN_PAPER, bright * DARK_SHARE) ? 1 : 0));
  const lit = () => Array.from(paper.keys()).filter((i) => paper[i]);
  if (bright < MIN_PAPER) return { paper, even: true };
  const tints = rgb.map((channel) => Float32Array.from(channel, (v, i) => v / Math.max(1, luma[i])));
  const usual = tints.map(
    (tint) =>
      quantiles(
        lit().map((i) => tint[i]),
        0.5,
      )[0],
  );
  for (const i of lit()) {
    if (tints.some((tint, c) => Math.abs(tint[i] - usual[c]) > OTHER_TINT)) paper[i] = 0;
  }
  const cells = lit();
  if (!cells.length) return { paper, even: true };
  const [low] = quantiles(
    cells.map((i) => luma[i]),
    0.1,
  );
  const evenTint = tints.every((tint) => {
    const [from, to] = quantiles(
      cells.map((i) => tint[i]),
      0.1,
      0.9,
    );
    return to - from <= EVEN_TINT;
  });
  return { paper, even: low >= bright * EVEN_SHARE && evenTint };
}

/** Calls `visit` with the cell and its neighbours inside the grid. */
function around(cell: number, cols: number, rows: number, visit: (near: number) => void): void {
  const x = cell % cols;
  const y = (cell - x) / cols;
  for (let ny = Math.max(0, y - 1); ny <= Math.min(rows - 1, y + 1); ny++) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(cols - 1, x + 1); nx++) visit(ny * cols + nx);
  }
}

/** Cells without paper take the average of their neighbours, ring by ring from the paper outwards. */
function fillGaps(grids: Grid[], paper: Uint8Array, cols: number, rows: number): void {
  const known = paper.slice();
  let missing = Array.from(known.keys()).filter((i) => !known[i]);
  while (missing.length) {
    const found: number[] = [];
    for (const cell of missing) {
      const sums = grids.map(() => 0);
      let n = 0;
      around(cell, cols, rows, (near) => {
        if (!known[near]) return;
        n++;
        grids.forEach((grid, g) => (sums[g] += grid[near]));
      });
      if (!n) continue;
      grids.forEach((grid, g) => (grid[cell] = sums[g] / n));
      found.push(cell);
    }
    for (const cell of found) known[cell] = 1;
    missing = missing.filter((cell) => !known[cell]);
  }
}

/** 3x3 median: a cell full of text stands out from its neighbours; the edge of a shadow stays where it is. */
function smooth(grid: Grid, cols: number, rows: number): Grid {
  return grid.map((_, cell) => {
    const near: number[] = [];
    around(cell, cols, rows, (i) => near.push(grid[i]));
    return near.sort((a, b) => a - b)[near.length >> 1];
  });
}

/** The correction a page needs, or `undefined` when its light is already even. */
export function measureLighting(image: Raster): Lighting | undefined {
  const { width, height } = image;
  if (width < MIN_SIDE || height < MIN_SIDE) return undefined;
  const cell = Math.max(MIN_CELL, Math.floor(Math.min(width, height) / CELLS));
  const cols = Math.max(1, Math.round(width / cell));
  const rows = Math.max(1, Math.round(height / cell));
  const levels = measureCells(image, cols, rows);
  const { paper, even } = judgeCells(levels);
  if (even) return undefined;
  fillGaps(levels, paper, cols, rows);
  const [gray, r, g, b] = levels.map((level) =>
    smooth(level, cols, rows).map((v) => 255 / (Math.max(1, v) * WHITE_SHARE)),
  );
  return { cols, rows, gray, color: [r, g, b] };
}

/** For each pixel position along one side: the cell before it and how far (0..1) it is towards the next. */
function positions(size: number, cells: number): { index: Int32Array; weight: Float32Array } {
  const index = new Int32Array(size);
  const weight = new Float32Array(size);
  for (let p = 0; p < size; p++) {
    const at = Math.min(cells - 1, Math.max(0, ((p + 0.5) * cells) / size - 0.5));
    index[p] = Math.min(Math.floor(at), Math.max(0, cells - 2));
    weight[p] = at - index[p];
  }
  return { index, weight };
}

/** Multiplies `data` (every `stride`th byte from `offset`) by the grid's factors, interpolated between cell centres. */
function applyGrid(
  data: Uint8Array | Uint8ClampedArray,
  out: Uint8Array | Uint8ClampedArray,
  { width, height }: { width: number; height: number },
  { cols, rows }: Lighting,
  grid: Grid,
  stride: number,
  offset: number,
): void {
  const x = positions(width, cols);
  const y = positions(height, rows);
  const line = new Float32Array(cols + 1);
  let i = offset;
  for (let row = 0; row < height; row++) {
    const top = y.index[row] * cols;
    const bottom = Math.min(rows - 1, y.index[row] + 1) * cols;
    const wy = y.weight[row];
    for (let c = 0; c < cols; c++) line[c] = grid[top + c] + (grid[bottom + c] - grid[top + c]) * wy;
    line[cols] = line[cols - 1];
    for (let col = 0; col < width; col++, i += stride) {
      const c = x.index[col];
      const value = data[i] * (line[c] + (line[c + 1] - line[c]) * x.weight[col]);
      out[i] = value < 255 ? (value + 0.5) | 0 : 255;
    }
  }
}

export function lightGray(gray: Uint8Array, size: { width: number; height: number }, lighting: Lighting): Uint8Array {
  const out = new Uint8Array(gray.length);
  applyGrid(gray, out, size, lighting, lighting.gray, 1, 0);
  return out;
}

export function lightColor(image: Raster, lighting: Lighting): Raster {
  const data = new Uint8ClampedArray(image.data);
  lighting.color.forEach((grid, channel) => applyGrid(image.data, data, image, lighting, grid, 4, channel));
  return { width: image.width, height: image.height, data };
}

/** The page with shadows and coloured light taken out. Returns `image` itself when the light is already even. */
export function evenLight(image: Raster): Raster {
  checkRaster(image);
  const lighting = measureLighting(image);
  return lighting ? lightColor(image, lighting) : image;
}

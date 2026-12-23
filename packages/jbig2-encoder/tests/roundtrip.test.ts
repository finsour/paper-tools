import { describe, expect, it } from 'vitest';
import { encodeForPdf, type Bitmap } from '../src/index.js';
import { cleanBits, decodeWithPdfjs, makeBitmap, noise, textPage } from './support.js';

async function expectLossless(bitmap: Bitmap): Promise<void> {
  for (const codec of ['jbig2', 'g4'] as const) {
    const decoded = await decodeWithPdfjs(encodeForPdf(bitmap, { codec }));
    expect(Buffer.from(decoded).equals(Buffer.from(cleanBits(bitmap))), `${codec} pixels`).toBe(true);
  }
}

const SHAPES: [string, Bitmap][] = [
  ['one white pixel', makeBitmap(1, 1, () => false)],
  ['one black pixel', makeBitmap(1, 1, () => true)],
  ['all white', makeBitmap(321, 40, () => false)],
  ['all black', makeBitmap(321, 40, () => true)],
  ['checkerboard', makeBitmap(97, 53, (x, y) => ((x + y) & 1) === 1)],
  ['random noise', noise(203, 151)],
  ['sparse noise', noise(640, 200, 0.02)],
  ['dense noise', noise(640, 200, 0.97)],
  ['vertical lines', makeBitmap(200, 60, (x) => x % 9 === 0)],
  ['horizontal lines', makeBitmap(200, 60, (_x, y) => y % 7 < 2)],
  ['slanted lines', makeBitmap(150, 150, (x, y) => (x + 3 * y) % 23 < 4)],
  ['text-like page', textPage(620, 877)],
  ['repeated rows', makeBitmap(500, 300, (x, y) => (x * 7 + Math.floor(y / 50)) % 13 < 5)],
  ['tall and narrow', noise(1, 500)],
  ['one row', noise(3000, 1)],
  ['runs around the make-up limits', makeBitmap(6000, 8, (x, y) => x >= [0, 63, 64, 1728, 1792, 2560, 2624, 5600][y])],
  ['long black and white runs', makeBitmap(9000, 6, (x, y) => (y % 2 ? x < 5400 : x >= 2561 && x < 8000))],
  ['widest page', makeBitmap(65535, 3, (x, y) => y === 1 && x > 40000)],
];

describe('decoded by pdf.js', () => {
  it.each(SHAPES)('%s', async (_name, bitmap) => {
    await expectLossless(bitmap);
  });

  it('widths 1 to 70', async () => {
    for (let width = 1; width <= 70; width++) await expectLossless(noise(width, 9, 0.4, width));
  });

  it('every white and black run length up to 2700', async () => {
    let edge = 0;
    let run = 0;
    const edges = new Set<number>();
    while (run < 2700) edges.add((edge += ++run));
    const colourAt = new Uint8Array(edge);
    for (let x = 0, black = 0; x < edge; x++) {
      if (edges.has(x)) black ^= 1;
      colourAt[x] = black;
    }
    // The run lengths grow by one, so both colours get odd and even ones; the inverse swaps them.
    for (const invert of [0, 1]) {
      for (let from = 0; from < edge; from += 60000) {
        const width = Math.min(60000, edge - from);
        await expectLossless(makeBitmap(width, 1, (x) => (colourAt[from + x] ^ invert) === 1));
      }
    }
  }, 120_000);

  it('ignores garbage in the padding bits', async () => {
    for (const width of [1, 5, 13, 63]) {
      const clean = noise(width, 12, 0.3);
      const data = clean.data.slice();
      const stride = Math.ceil(width / 8);
      for (let y = 0; y < clean.height; y++) data[y * stride + stride - 1] |= 0xff >> (width & 7);
      const dirty = { ...clean, data };
      for (const codec of ['jbig2', 'g4'] as const) {
        expect(encodeForPdf(dirty, { codec })).toEqual(encodeForPdf(clean, { codec }));
      }
      await expectLossless(dirty);
    }
  });
});

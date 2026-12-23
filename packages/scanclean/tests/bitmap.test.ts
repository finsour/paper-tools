import { describe, expect, it } from 'vitest';
import { bitmapToRaster, ScanError, toBlackAndWhite } from '../src/index.js';
import { bit, flat, paint, textPage } from './pages.js';

describe('toBlackAndWhite', () => {
  it('packs rows into bytes and leaves the padding bits 0', () => {
    const bitmap = toBlackAndWhite(flat(11, 3, 0));
    expect(Array.from(bitmap.data)).toEqual([0xff, 0xe0, 0xff, 0xe0, 0xff, 0xe0]);
  });

  it('removes specks and keeps larger marks', () => {
    const page = paint(100, 100, (x, y) => {
      const speck = x === 20 && y === 20;
      const mark = x >= 60 && x < 66 && y >= 60 && y < 66;
      return speck || mark ? [0, 0, 0] : [240, 240, 240];
    });
    expect(bit(toBlackAndWhite(page, { speck: 4 }), 20, 20)).toBe(0);
    expect(bit(toBlackAndWhite(page, { speck: 4 }), 62, 62)).toBe(1);
    expect(bit(toBlackAndWhite(page, { speck: 0 }), 20, 20)).toBe(1);
  });

  it('removes a speck made of touching runs as one group', () => {
    // A U shape: two arms that only join in the last row.
    const page = paint(20, 20, (x, y) => {
      const u = y >= 5 && y <= 9 && (x === 5 || x === 9 || (y === 9 && x > 5 && x < 9));
      return u ? [0, 0, 0] : [240, 240, 240];
    });
    expect(bit(toBlackAndWhite(page, { speck: 13 }), 5, 5)).toBe(1);
    expect(bit(toBlackAndWhite(page, { speck: 14 }), 5, 5)).toBe(0);
  });

  it('fills large black areas', () => {
    const page = paint(400, 400, (x, y) => (x > 50 && x < 350 && y > 50 && y < 350 ? [10, 10, 10] : [240, 240, 240]));
    expect(bit(toBlackAndWhite(page), 200, 200)).toBe(1);
  });
});

describe('bitmapToRaster', () => {
  it('gives the same bitmap back', () => {
    const bitmap = toBlackAndWhite(textPage(203, 150));
    expect(toBlackAndWhite(bitmapToRaster(bitmap), { speck: 0 }).data).toEqual(bitmap.data);
  });

  it('rejects data of the wrong length', () => {
    expect(() => bitmapToRaster({ width: 9, height: 2, data: new Uint8Array(2) })).toThrow(ScanError);
  });
});

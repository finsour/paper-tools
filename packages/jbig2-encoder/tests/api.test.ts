import { describe, expect, it } from 'vitest';
import { BitmapError, encodeForPdf, encodeG4, encodeJbig2, encodeTiff, toBitmap, type Bitmap } from '../src/index.js';
import { makeBitmap, noise, textPage } from './support.js';

const code = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof BitmapError ? error.code : 'other';
  }
  return undefined;
};

describe('validation', () => {
  const bad: [string, unknown][] = [
    ['nothing', undefined],
    ['zero width', { width: 0, height: 1, data: new Uint8Array(0) }],
    ['fractional height', { width: 8, height: 1.5, data: new Uint8Array(2) }],
    ['short data', { width: 9, height: 1, data: new Uint8Array(1) }],
    ['long data', { width: 8, height: 1, data: new Uint8Array(2) }],
    ['plain array', { width: 8, height: 1, data: [0] }],
  ];

  it.each(bad)('rejects %s', (_name, input) => {
    for (const encode of [encodeG4, encodeJbig2, encodeForPdf, encodeTiff]) {
      expect(code(() => encode(input as Bitmap))).toBe('invalid-input');
    }
  });

  it('rejects pages over the limits', () => {
    const data = new Uint8Array(1);
    expect(code(() => encodeG4({ width: 65536, height: 1, data }))).toBe('too-large');
    expect(code(() => encodeJbig2({ width: 20000, height: 20000, data }))).toBe('too-large');
    expect(code(() => toBitmap({ width: 20000, height: 20000, data }))).toBe('too-large');
  });

  it('rejects bad options', () => {
    const bitmap = noise(8, 8);
    expect(code(() => encodeJbig2(bitmap, { container: 'x' as 'pdf' }))).toBe('invalid-input');
    expect(code(() => encodeForPdf(bitmap, { codec: 'x' as 'g4' }))).toBe('invalid-input');
    expect(code(() => encodeTiff([]))).toBe('invalid-input');
    expect(code(() => encodeTiff(bitmap, { dpi: 0 }))).toBe('invalid-input');
    expect(code(() => toBitmap({ width: 2, height: 2, data: new Uint8Array(12) }))).toBe('invalid-input');
    expect(code(() => toBitmap({ width: 1, height: 1, data: new Uint8Array(1) }, { threshold: NaN }))).toBe(
      'invalid-input',
    );
  });
});

describe('encoders', () => {
  it('leave the input alone and give the same bytes every time', () => {
    const bitmap = textPage(203, 100);
    const before = bitmap.data.slice();
    const encode = () => [encodeJbig2(bitmap), encodeG4(bitmap), encodeTiff([bitmap, bitmap])];
    expect(encode()).toEqual(encode());
    expect(bitmap.data).toEqual(before);
  });

  it('write a file header and end segments around the same page', () => {
    const bitmap = textPage(64, 64);
    const embedded = encodeJbig2(bitmap);
    const file = encodeJbig2(bitmap, { container: 'file' });
    expect([...file.subarray(0, 13)]).toEqual([0x97, 0x4a, 0x42, 0x32, 13, 10, 26, 10, 1, 0, 0, 0, 1]);
    expect(file.subarray(13, 13 + embedded.length)).toEqual(embedded);
    expect(file.length).toBe(13 + embedded.length + 2 * 11);
    expect([...embedded.subarray(-2)]).toEqual([0xff, 0xac]);
  });

  it('pay almost nothing for repeated rows', () => {
    const bitmap = makeBitmap(2000, 2000, (x) => x % 40 < 20);
    expect(encodeJbig2(bitmap).length).toBeLessThan(200);
  });

  it('pick the smaller codec for PDF', () => {
    for (const bitmap of [noise(1, 1), textPage(600, 400), noise(300, 300)]) {
      const sizes = [encodeJbig2(bitmap).length, encodeG4(bitmap).length];
      expect(encodeForPdf(bitmap).data.length).toBe(Math.min(...sizes));
    }
  });
});

describe('encodeTiff', () => {
  const tags = (file: Uint8Array) => {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const pages: Map<number, number>[] = [];
    for (let at = view.getUint32(4, true); at; at = view.getUint32(at + 2 + view.getUint16(at, true) * 12, true)) {
      expect(at % 2).toBe(0);
      const entries = new Map<number, number>();
      for (let i = 0; i < view.getUint16(at, true); i++) {
        const entry = at + 2 + i * 12;
        entries.set(view.getUint16(entry, true), view.getUint32(entry + 8, true));
      }
      expect([...entries.keys()]).toEqual([...entries.keys()].sort((a, b) => a - b));
      pages.push(entries);
    }
    return { pages, view };
  };

  it('chains one directory per page with the Group 4 strip and resolution', () => {
    const bitmaps = [textPage(100, 40), noise(9, 9), noise(17, 5)];
    const file = encodeTiff(bitmaps, { dpi: 200 });
    const { pages, view } = tags(file);
    expect(pages).toHaveLength(3);
    pages.forEach((entries, i) => {
      const strip = file.subarray(entries.get(273)!, entries.get(273)! + entries.get(279)!);
      expect(strip).toEqual(encodeG4(bitmaps[i]));
      expect([entries.get(256), entries.get(257)]).toEqual([bitmaps[i].width, bitmaps[i].height]);
      expect(entries.get(297)).toBe(i | (3 << 16));
      const at = entries.get(282)!;
      expect(view.getUint32(at, true) / view.getUint32(at + 4, true)).toBe(200);
    });
  });

  it('leaves the multi-page tags out of a single page', () => {
    const { pages } = tags(encodeTiff(noise(10, 10)));
    expect(pages).toHaveLength(1);
    expect(pages[0].has(254) || pages[0].has(297)).toBe(false);
  });
});

describe('toBitmap', () => {
  it('splits grey pixels with Otsu or a given threshold', () => {
    const image = { width: 4, height: 1, data: Uint8Array.of(10, 30, 200, 220) };
    expect(toBitmap(image).data).toEqual(Uint8Array.of(0b11000000));
    expect(toBitmap(image, { threshold: 30 }).data).toEqual(Uint8Array.of(0b10000000));
  });

  it('handles pure black and white and uniform pages', () => {
    expect(toBitmap({ width: 2, height: 1, data: Uint8Array.of(0, 255) }).data[0]).toBe(0b10000000);
    expect(toBitmap({ width: 2, height: 1, data: Uint8Array.of(255, 255) }).data[0]).toBe(0);
    expect(toBitmap({ width: 2, height: 1, data: Uint8Array.of(0, 0) }).data[0]).toBe(0b11000000);
  });

  it('reads RGBA blended on white', () => {
    const data = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 255, 255]);
    const before = data.slice();
    expect(toBitmap({ width: 4, height: 1, data }, { threshold: 128 }).data[0]).toBe(0b10010000);
    expect(data).toEqual(before);
  });
});

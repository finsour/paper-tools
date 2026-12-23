import { describe, expect, it } from 'vitest';
import { cleanScan, evenLight, rotate, ScanError, type Look, type Raster } from '../src/index.js';
import { agreement, flat, LIGHTS, paint, pixel, textPage } from './pages.js';

const LOOKS: Look[] = ['color', 'gray', 'bw'];
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof ScanError ? error.code : error;
  }
};

describe('evenLight', () => {
  it('returns the same object when the light is even', () => {
    for (const page of [textPage(400, 500), flat(300, 300, 255), flat(300, 300, 0), flat(1, 1, 128)]) {
      expect(evenLight(page)).toBe(page);
    }
  });

  it.each(Object.entries(LIGHTS))('makes the paper white under a %s shadow', (_, light) => {
    const lit = evenLight(textPage(600, 800, 0, light));
    for (const [x, y] of [
      [10, 10],
      [590, 10],
      [10, 790],
      [590, 790],
      [300, 400],
    ]) {
      expect(pixel(lit, x, y)[0]).toBeGreaterThan(235);
    }
  });

  it('takes out coloured light but keeps a coloured stamp', () => {
    const page = paint(600, 600, (x, y) => {
      const stamp = Math.hypot(x - 300, y - 300) < 50;
      const [r, g, b] = stamp ? [200, 40, 40] : [230, 230, 230];
      return [r, g * (1 - (0.25 * x) / 600), b * (1 - (0.4 * x) / 600)];
    });
    const lit = evenLight(page);
    const [r, g, b] = pixel(lit, 560, 100);
    expect(Math.min(r, g, b)).toBeGreaterThan(240);
    const [red, green] = pixel(lit, 300, 300);
    expect(red - green).toBeGreaterThan(130);
  });

  it('keeps a large dark picture dark', () => {
    const page = paint(600, 800, (x, y) => {
      const level = x > 150 && x < 450 && y > 200 && y < 500 ? 45 : 235 - (0.3 * 235 * x) / 600;
      return [level, level, level];
    });
    expect(pixel(evenLight(page), 300, 350)[0]).toBeLessThan(90);
    for (const look of LOOKS) {
      expect(pixel(cleanScan(page, { look }).image, 300, 350)[0]).toBeLessThan(90);
    }
  });
});

describe('cleanScan', () => {
  it.each(Object.entries(LIGHTS))('gives the same black and white under a %s shadow as in even light', (_, light) => {
    const options = { look: 'bw', straighten: false } as const;
    const even = cleanScan(textPage(600, 800), options);
    const shadowed = cleanScan(textPage(600, 800, 0, light), options);
    expect(shadowed.lightChanged).toBe(true);
    expect(agreement(even.bitmap!, shadowed.bitmap!)).toBeGreaterThanOrEqual(0.995);
  });

  it('takes out the slant', () => {
    const result = cleanScan(textPage(800, 1000, 2), { look: 'gray' });
    expect(result.angle).toBeCloseTo(2, 0);
    expect(result.image.width).toBeGreaterThan(800);
    expect(cleanScan(result.image, { look: 'gray' }).angle).toBe(0);
  });

  it('turns by a given angle, and not at all when asked not to', () => {
    const page = textPage(300, 400, 2);
    expect(cleanScan(page, { straighten: 3 }).angle).toBe(3);
    const kept = cleanScan(page, { straighten: false });
    expect([kept.angle, kept.image.width, kept.image.height]).toEqual([0, 300, 400]);
  });

  it('does not change the input', () => {
    const page = textPage(300, 400, 2, LIGHTS.side);
    const before = page.data.slice();
    for (const look of LOOKS) cleanScan(page, { look });
    expect(page.data).toEqual(before);
  });

  it.each([
    ['white', 255, 255],
    ['black', 0, 0],
  ])('keeps a %s page %s', (_, level, expected) => {
    for (const look of LOOKS) {
      const { image, angle } = cleanScan(flat(200, 300, level), { look });
      expect(angle).toBe(0);
      expect(pixel(image, 100, 150)[0]).toBe(expected);
    }
  });

  it('copes with tiny pictures and pictures without text', () => {
    const gradient = paint(200, 100, (x, y) => [x, y * 2, 120]);
    for (const page of [flat(1, 1, 90), flat(3, 70, 200), gradient]) {
      for (const look of LOOKS) expect(cleanScan(page, { look }).image.data.length).toBeGreaterThan(0);
    }
  });

  it('rejects bad input', () => {
    const data = new Uint8ClampedArray(4);
    expect(code(() => cleanScan({ width: 2, height: 2, data }))).toBe('invalid-input');
    expect(code(() => cleanScan({ width: 0, height: 2, data }))).toBe('invalid-input');
    expect(code(() => cleanScan({ width: 1.5, height: 2, data }))).toBe('invalid-input');
    expect(code(() => cleanScan({ width: 20_000, height: 10_000, data }))).toBe('too-large');
    expect(code(() => cleanScan(flat(2, 2, 0), { look: 'sepia' as Look }))).toBe('invalid-input');
    expect(code(() => cleanScan(flat(2, 2, 0), { straighten: NaN }))).toBe('invalid-input');
    expect(code(() => rotate(flat(2, 2, 0), Infinity))).toBe('invalid-input');
    expect(code(() => evenLight(undefined as unknown as Raster))).toBe('invalid-input');
  });

  it('stops when the signal is already aborted', () => {
    const reason = new Error('stop');
    expect(() => cleanScan(flat(2, 2, 0), { signal: AbortSignal.abort(reason) })).toThrow(reason);
  });
});

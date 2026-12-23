import { describe, expect, it } from 'vitest';
import { measureSlant, rotate } from '../src/index.js';
import { flat, LIGHTS, paint, pixel, textPage } from './pages.js';

describe('measureSlant', () => {
  it.each([-4, -2.5, -1, -0.4, 0, 0.6, 1.7, 3, 4])('finds a slant of %s degrees within 0.1', (slant) => {
    expect(Math.abs(measureSlant(textPage(900, 1100, slant)) - slant)).toBeLessThanOrEqual(0.1);
  });

  it('finds the slant on a shadowed page', () => {
    expect(Math.abs(measureSlant(textPage(900, 1100, 2, LIGHTS.band)) - 2)).toBeLessThanOrEqual(0.1);
  });

  it('gives 0 without clear lines', () => {
    let seed = 1;
    const noise = paint(300, 300, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const level = seed >>> 24;
      return [level, level, level];
    });
    for (const page of [flat(300, 300, 255), flat(300, 300, 0), flat(1, 1, 0), noise]) {
      expect(measureSlant(page)).toBe(0);
    }
  });
});

describe('rotate', () => {
  it('returns the same object for no turn', () => {
    const page = flat(10, 10, 0);
    expect(rotate(page, 0)).toBe(page);
    expect(rotate(page, 360)).toBe(page);
  });

  it('turns clockwise for positive degrees', () => {
    // A black pixel at the top left ends up at the top right.
    const page = paint(3, 3, (x, y) => (x === 0 && y === 0 ? [0, 0, 0] : [255, 255, 255]));
    expect(pixel(rotate(page, 90), 2, 0)).toEqual([0, 0, 0, 255]);
  });

  it('grows the picture and fills the corners with white', () => {
    const turned = rotate(flat(100, 60, 0), 10);
    expect([turned.width, turned.height]).toEqual([109, 77]);
    expect(pixel(turned, 0, 0)).toEqual([255, 255, 255, 255]);
    expect(pixel(turned, 54, 38)).toEqual([0, 0, 0, 255]);
  });
});

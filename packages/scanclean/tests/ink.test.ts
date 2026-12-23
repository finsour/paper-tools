import { describe, expect, it } from 'vitest';
import { cutOutInk, ScanError, type Raster } from '../src/index.js';
import { flat, paint, pixel, type Rgb } from './pages.js';

/** A thick stroke of the given colour on paper, under a shadow from the right. */
const signed = (ink: Rgb): Raster =>
  paint(600, 300, (x, y) => {
    const stroke = x >= 100 && x < 500 && Math.abs(y - 150 - 40 * Math.sin(x / 40)) < 6;
    const light = 1 - (0.5 * x) / 600;
    const [r, g, b] = stroke ? ink : [235, 235, 235];
    return [r * light, g * light, b * light];
  });

const alphas = ({ data }: Raster) => data.filter((_, i) => i % 4 === 3);

describe('cutOutInk', () => {
  it('cuts the ink out of a shadowed photo, cropped with a margin', () => {
    const cut = cutOutInk(signed([30, 40, 120]));
    expect(cut.width).toBeGreaterThanOrEqual(400);
    expect(cut.width).toBeLessThan(450);
    expect(cut.height).toBeLessThan(140);
    expect(pixel(cut, 0, 0)[3]).toBe(0);
    // Only the stroke is opaque: 400 pixels long, about 12 high.
    const inked = alphas(cut).filter((a) => a > 128).length;
    expect(inked).toBeGreaterThan(4000);
    expect(inked).toBeLessThan(7000);
  });

  it('keeps the colour of a stamp, or uses a flat ink on request', () => {
    const colorOfInk = (image: Raster) => {
      const i = alphas(image).indexOf(255);
      return Array.from(image.data.subarray(i * 4, i * 4 + 3));
    };
    const [r, g] = colorOfInk(cutOutInk(signed([190, 30, 30])));
    expect(r - g).toBeGreaterThan(100);
    expect(colorOfInk(cutOutInk(signed([190, 30, 30]), { ink: 'blue' }))).toEqual([16, 48, 160]);
    expect(colorOfInk(cutOutInk(signed([190, 30, 30]), { ink: 'black' }))).toEqual([17, 17, 17]);
  });

  it.each([
    ['blank paper', flat(300, 200, 235)],
    ['a tiny picture', flat(1, 1, 255)],
  ])('throws no-ink for %s', (_, page) => {
    expect(() => cutOutInk(page)).toThrow(expect.objectContaining({ code: 'no-ink' }) as ScanError);
  });

  it('does not change the input', () => {
    const page = signed([0, 0, 0]);
    const before = page.data.slice();
    cutOutInk(page);
    expect(page.data).toEqual(before);
  });
});

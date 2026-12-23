// Synthetic pages: lines of text-like bars, drawn with a slant and lit the way phone photos are.
import type { Bitmap, Raster } from '../src/index.js';

export type Rgb = [number, number, number];
/** The light at (x, y), both 0..1, as a share of full light. */
export type Light = (x: number, y: number) => number;

export const LIGHTS: Record<string, Light> = {
  side: (x) => 1 - 0.45 * x,
  corner: (x, y) => 1 - 0.55 * Math.max(0, 1 - Math.hypot(1 - x, 1 - y) / 1.1),
  band: (x, y) => 1 - 0.45 / (1 + Math.exp((-6 * (x + y * 0.6 - 0.7)) / 0.12)),
};

export function paint(width: number, height: number, colorAt: (x: number, y: number) => Rgb): Raster {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(colorAt(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

export const flat = (width: number, height: number, level: number): Raster =>
  paint(width, height, () => [level, level, level]);

/** Whether the point of a level page lies on a letter: rows of bars in words of different lengths. */
function isInk(x: number, y: number, width: number, height: number): boolean {
  if (x < width * 0.08 || x > width * 0.9 || y < height * 0.08 || y > height * 0.9) return false;
  const line = Math.floor(y / 24);
  if (y - line * 24 > 9) return false;
  const word = (x + line * 37) % (60 + ((line * 13) % 40));
  return word < 48 && x % 9 < 6;
}

/** A page of text turned `slant` degrees clockwise, with smooth edges. */
export function textPage(width: number, height: number, slant = 0, light: Light = () => 1): Raster {
  const angle = (slant * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return paint(width, height, (x, y) => {
    let ink = 0;
    for (const sx of [0.25, 0.75]) {
      for (const sy of [0.25, 0.75]) {
        const dx = x + sx - width / 2;
        const dy = y + sy - height / 2;
        if (isInk(cos * dx + sin * dy + width / 2, cos * dy - sin * dx + height / 2, width, height)) ink += 0.25;
      }
    }
    const level = (235 - 200 * ink) * light(x / width, y / height);
    return [level, level, level];
  });
}

export const pixel = ({ width, data }: Raster, x: number, y: number): number[] =>
  Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4));

export const bit = ({ width, data }: Bitmap, x: number, y: number): number =>
  (data[y * Math.ceil(width / 8) + (x >> 3)] >> (7 - (x & 7))) & 1;

/** The share of pixels on which two bitmaps of the same size agree. */
export function agreement(a: Bitmap, b: Bitmap): number {
  let same = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) same += bit(a, x, y) === bit(b, x, y) ? 1 : 0;
  }
  return same / (a.width * a.height);
}

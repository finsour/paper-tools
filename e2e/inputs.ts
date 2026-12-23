// Test inputs. Integer arithmetic only, so every engine builds the same bytes.
import { onePagePdf } from '../demo/src/pdf-writer';

/** A page photo: lines of "words" that fall to the right, light that fades to one side, and a little noise. */
export function page(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      seed = (seed * 75) % 65537;
      // The line a pixel belongs to drops 3 pixels in 100.
      const row = y - Math.floor((x * 3) / 100);
      const word = Math.floor(x / 9) % 7;
      const ink = row > 40 && row < height - 60 && row % 28 < 9 && x > 40 && x < width - 40 && word > 0 && x % 9 < 6;
      const light = 250 - Math.floor((x * 90) / width) - (seed % 7);
      const value = ink ? 40 : light;
      data[i] = value;
      data[i + 1] = value - 3;
      data[i + 2] = value - (ink ? -30 : 12);
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/** A one-page PDF with a raw picture drawn above 225 pixels per inch, so the lossy levels have work to do. */
export function colorPdf(width = 2000, height = 2800): Uint8Array {
  const { data } = page(width, height);
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) rgb.set(data.subarray(i * 4, i * 4 + 3), i * 3);
  return onePagePdf({ data: rgb, width, height, colorSpace: 'DeviceRGB', bitsPerComponent: 8 });
}

/** A one-page PDF with a raw 1-bit picture, which every level turns into JBIG2 or Group 4. */
export function bilevelPdf(width = 1240, height = 1754): Uint8Array {
  const { data } = page(width, height);
  const stride = Math.ceil(width / 8);
  const bits = new Uint8Array(stride * height).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4] < 100) bits[y * stride + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  }
  return onePagePdf({ data: bits, width, height, colorSpace: 'DeviceGray', bitsPerComponent: 1 });
}

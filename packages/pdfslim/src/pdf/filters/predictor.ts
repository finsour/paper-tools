// ISO 32000-2:2020 §7.4.4.4 (LZW and Flate predictor functions): TIFF Predictor 2 and the PNG
// predictors (10–15; each row carries its own filter type: None, Sub, Up, Average, Paeth, as in the PNG specification).
import { PdfSlimError } from '../../errors.js';

export interface PredictorParams {
  predictor: number;
  colors: number;
  bitsPerComponent: number;
  columns: number;
}

/** Undoes the predictor. Predictor 1 (or absent) returns the input. A short last row is decoded as far as it goes. */
export function unpredict(data: Uint8Array, p: PredictorParams): Uint8Array {
  if (p.predictor <= 1) return data;
  const { colors, bitsPerComponent: bpc, columns } = p;
  if (![1, 2, 4, 8, 16].includes(bpc) || colors < 1 || colors > 32 || columns < 1 || columns > 1 << 24)
    throw new PdfSlimError('damaged', 'A stream has invalid predictor parameters.');
  const rowBytes = Math.ceil((colors * bpc * columns) / 8);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  if (p.predictor === 2) return tiff(data, rowBytes, colors, bpc);
  if (p.predictor < 10) throw new PdfSlimError('unsupported', `Predictor ${p.predictor} is not defined.`);
  return png(data, rowBytes, bpp);
}

function png(data: Uint8Array, rowBytes: number, bpp: number): Uint8Array {
  const rows = Math.ceil(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  let prev = new Uint8Array(rowBytes);
  let o = 0;
  for (let i = 0; i < data.length; i += rowBytes + 1) {
    const type = data[i];
    const row = out.subarray(o, o + rowBytes);
    const n = Math.min(rowBytes, data.length - i - 1);
    for (let j = 0; j < n; j++) {
      const x = data[i + 1 + j];
      const a = j >= bpp ? row[j - bpp] : 0;
      const b = prev[j];
      const c = j >= bpp ? prev[j - bpp] : 0;
      switch (type) {
        case 1: row[j] = x + a; break;
        case 2: row[j] = x + b; break;
        case 3: row[j] = x + ((a + b) >> 1); break;
        case 4: {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          row[j] = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: row[j] = x; // 0, and unknown types as None
      } // prettier-ignore
    }
    prev = row;
    o += n;
    if (n < rowBytes) break;
  }
  return out.subarray(0, o);
}

function tiff(data: Uint8Array, rowBytes: number, colors: number, bpc: number): Uint8Array {
  const out = data.slice();
  for (let r = 0; r + rowBytes <= out.length; r += rowBytes) {
    if (bpc === 8) {
      for (let j = colors; j < rowBytes; j++) out[r + j] = (out[r + j] + out[r + j - colors]) & 0xff;
    } else if (bpc === 16) {
      for (let j = colors * 2; j + 1 < rowBytes; j += 2) {
        const v = ((out[r + j] << 8) | out[r + j + 1]) + ((out[r + j - colors * 2] << 8) | out[r + j - colors * 2 + 1]);
        out[r + j] = (v >> 8) & 0xff;
        out[r + j + 1] = v & 0xff;
      }
    } else {
      // 1, 2 or 4 bits: unpack the row's samples, add the left sample of the same colour, repack.
      const mask = (1 << bpc) - 1;
      const n = Math.floor((rowBytes * 8) / bpc);
      const get = (k: number) => (out[r + ((k * bpc) >> 3)] >> (8 - bpc - ((k * bpc) & 7))) & mask;
      const set = (k: number, v: number) => {
        const idx = r + ((k * bpc) >> 3);
        const shift = 8 - bpc - ((k * bpc) & 7);
        out[idx] = (out[idx] & ~(mask << shift)) | ((v & mask) << shift);
      };
      for (let k = colors; k < n; k++) set(k, get(k) + get(k - colors));
    }
  }
  return out;
}

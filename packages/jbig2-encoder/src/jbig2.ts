/**
 * ITU-T T.88: segments (7.2, 7.4), file organisation (Annex D) and generic region coding (6.2)
 * with template 0, nominal adaptive pixels and typical prediction (TPGDON).
 */
import { MqEncoder } from './arith.js';
import { bytesPerRow, checkBitmap, lastByteMask, type Bitmap } from './bitmap.js';
import { concatBytes } from './bytes.js';
import { BitmapError } from './errors.js';

const SEGMENT = { genericRegion: 39, pageInformation: 48, endOfPage: 49, endOfFile: 51 };
/** Context of the "typical row" flag for template 0 (6.2.5.7). */
const SLTP_CONTEXT = 0x9b25;
const FILE_HEADER = [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0, 0, 0, 1];
const TPGDON = 0x08;
/** (3,-1), (-3,-1), (2,-2), (-2,-2) as signed bytes. */
const NOMINAL_AT_PIXELS = [0x03, 0xff, 0xfd, 0xff, 0x02, 0xfe, 0xfe, 0xfe];

function sameRow(data: Uint8Array, row: number, stride: number, mask: number): boolean {
  const start = row * stride;
  const last = start + stride - 1;
  // The row above the first one counts as white.
  for (let i = start; i < last; i++) if (data[i] !== (row ? data[i - stride] : 0)) return false;
  return (data[last] & mask) === (row ? data[last - stride] & mask : 0);
}

/** One byte (0 or 1) a pixel; the bytes after the width stay 0. */
function unpackRow(data: Uint8Array, start: number, width: number, pixels: Uint8Array): void {
  for (let x = 0; x < width; x += 8) {
    const byte = data[start + (x >> 3)];
    const count = Math.min(8, width - x);
    for (let bit = 0; bit < count; bit++) pixels[x + bit] = (byte >> (7 - bit)) & 1;
  }
}

/**
 * The context holds 5 pixels of row y-2 (x-2..x+2) in bits 15-11, 7 of row y-1 (x-3..x+3) in bits 10-4
 * and 4 of row y (x-4..x-1) in bits 3-0, so one shift moves it to the next pixel.
 */
function encodeRow(mq: MqEncoder, above2: Uint8Array, above1: Uint8Array, row: Uint8Array, width: number): void {
  let context =
    (above2[0] << 13) |
    (above2[1] << 12) |
    (above2[2] << 11) |
    (above1[0] << 7) |
    (above1[1] << 6) |
    (above1[2] << 5) |
    (above1[3] << 4);
  for (let x = 0; x < width; x++) {
    const bit = row[x];
    mq.encode(context, bit);
    context = ((context << 1) & 0xf7ee) | (above2[x + 3] << 11) | (above1[x + 4] << 4) | bit;
  }
}

function encodeGenericRegion({ width, height, data }: Bitmap): Uint8Array {
  const stride = bytesPerRow(width);
  const mask = lastByteMask(width);
  const mq = new MqEncoder(1 << 16);
  let above2 = new Uint8Array(width + 4);
  let above1 = new Uint8Array(width + 4);
  let row = new Uint8Array(width + 4);
  let previousTypical = false;
  for (let y = 0; y < height; y++) {
    const typical = sameRow(data, y, stride, mask);
    mq.encode(SLTP_CONTEXT, Number(typical !== previousTypical));
    previousTypical = typical;
    if (typical) {
      above2.set(above1);
      continue;
    }
    unpackRow(data, y * stride, width, row);
    encodeRow(mq, above2, above1, row, width);
    [above2, above1, row] = [above1, row, above2];
  }
  return mq.finish();
}

function uint32(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, i) => view.setUint32(i * 4, value));
  return bytes;
}

/** Segment header (7.2) followed by its data. No segment here refers to another one. */
function segment(number: number, type: number, page: number, ...data: Uint8Array[]): Uint8Array {
  const body = concatBytes(data);
  return concatBytes([uint32(number), Uint8Array.of(type, 0, page), uint32(body.length), body]);
}

/** 'pdf' gives the segments for a JBIG2Decode stream, 'file' a complete .jb2 file. */
export function encodeJbig2(bitmap: Bitmap, options: { container?: 'pdf' | 'file' } = {}): Uint8Array {
  checkBitmap(bitmap);
  const { container = 'pdf' } = options;
  if (container !== 'pdf' && container !== 'file') {
    throw new BitmapError('invalid-input', `container must be 'pdf' or 'file', got ${String(container)}.`);
  }
  const { width, height } = bitmap;
  const segments = [
    // Unknown resolution, "eventually lossless" flag, no striping.
    segment(0, SEGMENT.pageInformation, 1, uint32(width, height, 0, 0), Uint8Array.of(1, 0, 0)),
    segment(
      1,
      SEGMENT.genericRegion,
      1,
      uint32(width, height, 0, 0),
      Uint8Array.of(0, TPGDON, ...NOMINAL_AT_PIXELS),
      encodeGenericRegion(bitmap),
    ),
  ];
  if (container === 'pdf') return concatBytes(segments);
  return concatBytes([
    Uint8Array.from(FILE_HEADER),
    ...segments,
    segment(2, SEGMENT.endOfPage, 1),
    segment(3, SEGMENT.endOfFile, 0),
  ]);
}

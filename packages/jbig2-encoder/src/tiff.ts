/** TIFF 6.0 bilevel image files with CCITT Group 4 data (Compression 4), one strip a page. */
import type { Bitmap } from './bitmap.js';
import { concatBytes } from './bytes.js';
import { BitmapError } from './errors.js';
import { encodeG4 } from './g4.js';

const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;
const MAX_PAGES = 65535;

/** An IFD entry: tag, type, count and the value or offset field. */
type Entry = [tag: number, type: number, count: number, value: number];

/** The offset of the next directory stays 0 until it is known. */
function directory(entries: Entry[]): Uint8Array {
  const bytes = new Uint8Array(2 + entries.length * 12 + 4);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, entries.length, true);
  entries.forEach(([tag, type, count, value], i) => {
    const at = 2 + i * 12;
    view.setUint16(at, tag, true);
    view.setUint16(at + 2, type, true);
    view.setUint32(at + 4, count, true);
    // Little endian: a short value lands in the first bytes of the field, as required.
    view.setUint32(at + 8, value, true);
  });
  return bytes;
}

function rational(numerator: number, denominator: number): Uint8Array {
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, numerator, true);
  view.setUint32(4, denominator, true);
  return bytes;
}

/** Strip, resolution value and directory of one page, placed at `offset`. */
function pageBlock(bitmap: Bitmap, offset: number, page: number, pageCount: number, dpi: number) {
  const strip = encodeG4(bitmap);
  const { width, height } = bitmap;
  const padding = strip.length & 1;
  const resolutionOffset = offset + strip.length + padding;
  const directoryOffset = resolutionOffset + 8;
  const entries: Entry[] = [
    [256, LONG, 1, width],
    [257, LONG, 1, height],
    [258, SHORT, 1, 1], // BitsPerSample
    [259, SHORT, 1, 4], // Compression: T.6
    [262, SHORT, 1, 0], // PhotometricInterpretation: WhiteIsZero
    [273, LONG, 1, offset], // StripOffsets
    [277, SHORT, 1, 1], // SamplesPerPixel
    [278, LONG, 1, height], // RowsPerStrip
    [279, LONG, 1, strip.length], // StripByteCounts
    [282, RATIONAL, 1, resolutionOffset], // XResolution
    [283, RATIONAL, 1, resolutionOffset], // YResolution, the same value
    [293, LONG, 1, 0], // T6Options
    [296, SHORT, 1, 2], // ResolutionUnit: inch
  ];
  if (pageCount > 1) {
    entries.unshift([254, LONG, 1, 2]); // NewSubfileType: one page of many
    entries.push([297, SHORT, 2, page | (pageCount << 16)]); // PageNumber
  }
  const ifd = directory(entries);
  const parts = [strip, new Uint8Array(padding), rational(Math.round(dpi * 1000), 1000), ifd];
  return { parts, ifd, directoryOffset, end: directoryOffset + ifd.length };
}

export function encodeTiff(pages: Bitmap | readonly Bitmap[], options: { dpi?: number } = {}): Uint8Array {
  const list: readonly Bitmap[] = Array.isArray(pages) ? pages : [pages as Bitmap];
  const { dpi = 300 } = options;
  if (list.length < 1 || list.length > MAX_PAGES) {
    throw new BitmapError('invalid-input', `A TIFF needs 1 to ${MAX_PAGES} pages, got ${list.length}.`);
  }
  if (!(dpi >= 1 && dpi <= 1_000_000)) {
    throw new BitmapError('invalid-input', `dpi must be a number from 1 to 1000000, got ${String(dpi)}.`);
  }
  const header = Uint8Array.of(0x49, 0x49, 42, 0, 0, 0, 0, 0);
  const parts: Uint8Array[] = [header];
  // Where the offset of the next directory has to be written: first in the header.
  let link: DataView = new DataView(header.buffer, 4, 4);
  let offset = header.length;
  list.forEach((bitmap, page) => {
    const block = pageBlock(bitmap, offset, page, list.length, dpi);
    link.setUint32(0, block.directoryOffset, true);
    link = new DataView(block.ifd.buffer, block.ifd.length - 4, 4);
    parts.push(...block.parts);
    offset = block.end;
  });
  return concatBytes(parts);
}

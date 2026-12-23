/** A page as a PDF image XObject (ISO 32000-2 7.4.6 CCITTFaxDecode, 7.4.7 JBIG2Decode, 8.9 images). */
import type { Bitmap } from './bitmap.js';
import { BitmapError } from './errors.js';
import { encodeG4 } from './g4.js';
import { encodeJbig2 } from './jbig2.js';

/** With these filters and DeviceGray, black stays black without a /Decode array. */
export interface PdfImage {
  data: Uint8Array;
  width: number;
  height: number;
  filter: 'JBIG2Decode' | 'CCITTFaxDecode';
  bitsPerComponent: 1;
  colorSpace: 'DeviceGray';
  decodeParms?: { K: -1; Columns: number; Rows: number };
}

function image({ width, height }: Bitmap, filter: PdfImage['filter'], data: Uint8Array): PdfImage {
  const common: PdfImage = { data, width, height, filter, bitsPerComponent: 1, colorSpace: 'DeviceGray' };
  return filter === 'CCITTFaxDecode' ? { ...common, decodeParms: { K: -1, Columns: width, Rows: height } } : common;
}

/** The smaller of the two codecs, unless one is asked for. */
export function encodeForPdf(bitmap: Bitmap, options: { codec?: 'smallest' | 'jbig2' | 'g4' } = {}): PdfImage {
  const { codec = 'smallest' } = options;
  if (codec !== 'smallest' && codec !== 'jbig2' && codec !== 'g4') {
    throw new BitmapError('invalid-input', `codec must be 'smallest', 'jbig2' or 'g4', got ${String(codec)}.`);
  }
  const g4 = codec === 'jbig2' ? undefined : encodeG4(bitmap);
  const jbig2 = codec === 'g4' ? undefined : encodeJbig2(bitmap);
  if (g4 && (!jbig2 || g4.length <= jbig2.length)) return image(bitmap, 'CCITTFaxDecode', g4);
  return image(bitmap, 'JBIG2Decode', jbig2!);
}

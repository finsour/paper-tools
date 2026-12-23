// Black and white pictures as JBIG2 or CCITT Group 4, whichever is smaller. Both are lossless.
import { encodeForPdf } from 'jbig2-encoder';
import { PdfDict, PdfName } from '../pdf/objects.js';

export interface EncodedImage {
  data: Uint8Array;
  filter: PdfName;
  parms?: PdfDict;
}

/** `rows` are 1-bit DeviceGray samples as a PDF holds them: packed, each row on a byte boundary, a 0 bit is black. */
export function encodeBilevel(rows: Uint8Array, width: number, height: number): EncodedImage {
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(stride * height);
  // In a Bitmap a 1 bit is black, and the padding bits of a row stay clear. Missing input reads as black, as readers do.
  const lastMask = 0xff << (stride * 8 - width);
  for (let i = 0; i < data.length; i++) data[i] = ~(rows[i] ?? 0) & (i % stride === stride - 1 ? lastMask : 0xff);
  const out = encodeForPdf({ width, height, data });
  const parms = out.decodeParms;
  return {
    data: out.data,
    filter: PdfName.of(out.filter),
    parms: parms && new PdfDict({ K: parms.K, Columns: parms.Columns, Rows: parms.Rows }),
  };
}

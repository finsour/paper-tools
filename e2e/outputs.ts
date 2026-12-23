// Run both in the test process and in the browser; the two results must be the same.
import type * as Jbig2 from 'jbig2-encoder';
import type * as PdfSlim from '@finsour/pdfslim';
import type * as ScanClean from 'scanclean';
import { bilevelPdf, colorPdf, page } from './inputs';

export interface Libraries {
  jbig2: typeof Jbig2;
  scanclean: typeof ScanClean;
  pdfslim: typeof PdfSlim;
}

export async function sha256(data: Uint8Array | Uint8ClampedArray): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 of everything the three packages make from the test inputs. */
export async function outputHashes({ jbig2, scanclean, pdfslim }: Libraries): Promise<Record<string, string>> {
  const photo = page(900, 1200);
  const bitmap = jbig2.toBitmap(photo);
  const outputs: Record<string, Uint8Array | Uint8ClampedArray> = {
    'encodeJbig2 pdf': jbig2.encodeJbig2(bitmap),
    'encodeJbig2 file': jbig2.encodeJbig2(bitmap, { container: 'file' }),
    encodeG4: jbig2.encodeG4(bitmap),
    encodeTiff: jbig2.encodeTiff([bitmap, bitmap]),
  };
  for (const look of ['color', 'gray', 'bw'] as const) {
    const result = scanclean.cleanScan(photo, { look });
    if (result.angle === 0 || !result.lightChanged) throw new Error('The test page must be slanted and unevenly lit.');
    outputs[`cleanScan ${look}`] = result.image.data;
    if (result.bitmap) outputs[`cleanScan ${look} bitmap`] = result.bitmap.data;
  }
  const pdfs = { colour: colorPdf(), 'black and white': bilevelPdf() };
  for (const [name, input] of Object.entries(pdfs)) {
    for (const level of ['lossless', 'balanced', 'strong'] as const) {
      const result = await pdfslim.compressPdf(input, { level });
      if (!result.changed) throw new Error(`compressPdf did not change the ${name} file at level ${level}.`);
      outputs[`compressPdf ${name} ${level}`] = result.data;
    }
  }
  const hashes: Record<string, string> = {};
  for (const [name, data] of Object.entries(outputs)) hashes[name] = await sha256(data);
  return hashes;
}

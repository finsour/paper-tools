// Every public function, used as an application would. Type-checked and run by check-packages.mjs.
import { BitmapError, encodeForPdf, encodeG4, encodeJbig2, encodeTiff, toBitmap, type PdfImage } from 'jbig2-encoder';
import { compressPdf, inspectPdf, PdfSlimError, type CompressResult } from '@finsour/pdfslim';
import {
  bitmapToRaster,
  cleanScan,
  cutOutInk,
  evenLight,
  measureSlant,
  rotate,
  ScanError,
  toBlackAndWhite,
  type Raster,
} from 'scanclean';

function check(condition: boolean, what: string): void {
  if (!condition) throw new Error(`Failed: ${what}`);
}

// A dark bar on white paper.
const data = new Uint8ClampedArray(200 * 100 * 4).fill(255);
for (let y = 40; y < 60; y++) data.fill(0, (y * 200 + 20) * 4, (y * 200 + 180) * 4);
for (let i = 3; i < data.length; i += 4) data[i] = 255;
const photo: Raster = { width: 200, height: 100, data };

const bitmap = toBitmap(photo, { threshold: 'auto' });
const image: PdfImage = encodeForPdf(bitmap);
check(encodeJbig2(bitmap).length > 0 && encodeG4(bitmap).length > 0 && image.data.length > 0, 'encoders');
check(encodeTiff([bitmap], { dpi: 200 }).length > 0, 'encodeTiff');

const cleaned = cleanScan(photo, { look: 'bw' });
check(cleaned.bitmap !== undefined, 'cleanScan');
check(rotate(evenLight(photo), -measureSlant(photo)).width === 200, 'the steps of scanclean');
check(bitmapToRaster(toBlackAndWhite(photo)).height === 100, 'toBlackAndWhite');
check(cutOutInk(photo).width < 200, 'cutOutInk');

// A one-page file without a cross-reference table, which pdfslim repairs.
const pdf = new TextEncoder().encode(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);
const result: CompressResult = await compressPdf(pdf, { level: 'strong' });
check(result.size <= pdf.length, 'compressPdf');
check((await inspectPdf(result.data)).pages === 1, 'inspectPdf');

const errors = [
  () => encodeG4({ width: 0, height: 0, data: new Uint8Array() }),
  () => cleanScan({ width: 0, height: 0, data: new Uint8ClampedArray() }),
];
for (const [i, run] of errors.entries()) {
  try {
    run();
    check(false, 'an error was expected');
  } catch (error) {
    check(error instanceof [BitmapError, ScanError][i]!, 'the error class');
  }
}
await compressPdf(new Uint8Array(3)).then(
  () => check(false, 'an error was expected'),
  (error: unknown) => check(error instanceof PdfSlimError && error.code === 'not-a-pdf', 'PdfSlimError'),
);
console.log('All public functions work.');

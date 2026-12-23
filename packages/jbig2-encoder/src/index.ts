/** Public API: lossless JBIG2 (ITU-T T.88), CCITT Group 4 (ITU-T T.6) and TIFF 6.0 for 1-bit pages. */
export { toBitmap } from './bitmap.js';
export type { Bitmap, PixelInput } from './bitmap.js';
export { BitmapError } from './errors.js';
export { encodeG4 } from './g4.js';
export { encodeJbig2 } from './jbig2.js';
export { encodeForPdf } from './pdf-image.js';
export type { PdfImage } from './pdf-image.js';
export { encodeTiff } from './tiff.js';

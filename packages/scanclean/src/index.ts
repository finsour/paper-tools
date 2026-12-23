// The public functions and types. The worker and its client are separate entries.
export { bitmapToRaster, toBlackAndWhite } from './bitmap.js';
export { cleanScan } from './clean.js';
export { ScanError, type ScanErrorCode } from './errors.js';
export { cutOutInk } from './ink.js';
export { evenLight } from './light.js';
export { measureSlant, rotate } from './slant.js';
export type { Bitmap, BwOptions, CleanOptions, CleanResult, InkOptions, Look, Raster } from './types.js';

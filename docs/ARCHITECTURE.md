# Architecture

Three packages in one repository. Each one is useful alone. Together they turn a photo of a page into a small, clean PDF.

```
photo ──> scanclean ──> bitmap ──> jbig2-encoder ──> bytes for a PDF or TIFF
PDF ───────────────────────────────> pdfslim (uses jbig2-encoder) ──> smaller PDF
```

| Package | Input | Output | Depends on |
| --- | --- | --- | --- |
| `jbig2-encoder` | a 1-bit bitmap | JBIG2, CCITT Group 4, TIFF | nothing |
| `scanclean` | RGBA pixels | RGBA pixels, or a 1-bit bitmap | nothing |
| `@finsour/pdfslim` | a PDF | a smaller PDF and a report | `fflate`, `jbig2-encoder` |

## Rules for all packages

1. **Pixels and bytes in, pixels and bytes out.** No DOM, no canvas and no network in the core. The same code runs in a page, a worker and Node, and gives the same bytes everywhere.
2. **The main entry never starts a worker.** `./worker` is a ready worker file and `./client` is a small typed wrapper around it (`scanclean` and `pdfslim`). `jbig2-encoder` takes milliseconds and has neither.
3. **ESM only, one file per module, `sideEffects: false`,** so a bundler keeps only what is imported.
4. **Inputs are never changed.** A function returns new data, or the same object when there was nothing to do.
5. **One error class per package** with a `code` from a closed union. The message says what to do. Cancelling throws `signal.reason`, as the platform does.
6. **Every limit is an option with a safe default,** because files come from strangers: sizes, object counts, nesting.
7. **Lossless means lossless.** `jbig2-encoder` has no symbol matching, which can swap similar characters.
8. TypeScript first. WebAssembly only if a measurement shows that TypeScript is too slow for a real page.
9. Code is written from the public specifications (ITU-T T.88, T.6, T.81, TIFF 6.0, ISO 32000-2). No code is taken from other encoders, PDF tools or paid products. A file that follows a specification names it in its header.

## `jbig2-encoder`

```ts
/** 1 bit per pixel, most significant bit first, rows padded to whole bytes, 1 = black. */
interface Bitmap { width: number; height: number; data: Uint8Array }

type PixelInput = { width: number; height: number; data: Uint8Array | Uint8ClampedArray }; // 1 (grey) or 4 (RGBA) bytes a pixel

function toBitmap(image: PixelInput, options?: { threshold?: number | 'auto' }): Bitmap;   // 'auto' = Otsu, the default
function encodeJbig2(bitmap: Bitmap, options?: { container?: 'pdf' | 'file' }): Uint8Array; // 'pdf' = embedded segments, the default
function encodeG4(bitmap: Bitmap): Uint8Array;                                              // T.6, ends with EOFB
function encodeTiff(pages: Bitmap | readonly Bitmap[], options?: { dpi?: number }): Uint8Array; // multi-page, Group 4
/** The smaller of the two, with everything a PDF writer needs for the image dictionary. */
function encodeForPdf(bitmap: Bitmap, options?: { codec?: 'smallest' | 'jbig2' | 'g4' }): PdfImage;
interface PdfImage {
  data: Uint8Array; width: number; height: number;
  filter: 'JBIG2Decode' | 'CCITTFaxDecode'; bitsPerComponent: 1; colorSpace: 'DeviceGray';
  decodeParms?: { K: -1; Columns: number; Rows: number };
}
class BitmapError extends Error { code: 'invalid-input' | 'too-large' }
```

JBIG2 (T.88): one page, one immediate generic region (type 38 or 39), arithmetic coding (Annex E), template 0 with the nominal adaptive pixels, typical prediction (TPGDON) for repeated rows. `file` adds the file header and the end-of-page and end-of-file segments.

## `scanclean`

```ts
interface Raster { width: number; height: number; data: Uint8ClampedArray } // RGBA; an ImageData fits

type Look = 'color' | 'gray' | 'bw';
interface CleanOptions {
  look?: Look;                       // default 'color'
  light?: boolean;                   // even out shadows, default true
  straighten?: boolean | number;     // true = measure the slant (default), a number = degrees
  bw?: BwOptions;
  signal?: AbortSignal;
}
interface CleanResult { image: Raster; bitmap?: Bitmap /* look 'bw' */; angle: number; lightChanged: boolean }

function cleanScan(image: Raster, options?: CleanOptions): CleanResult;

// The steps, for people who need one of them:
function evenLight(image: Raster): Raster;                       // the same object when the light is even
function measureSlant(image: Raster): number;                    // degrees, 0 when there are no clear lines
function rotate(image: Raster, degrees: number): Raster;         // grows the picture, white corners
function toBlackAndWhite(image: Raster, options?: BwOptions): Bitmap; // adaptive (Sauvola), specks removed
function bitmapToRaster(bitmap: Bitmap): Raster;
function cutOutInk(image: Raster, options?: InkOptions): Raster; // a signature or stamp on a clear background, cropped
class ScanError extends Error { code: 'invalid-input' | 'too-large' | 'no-ink' }

// scanclean/client
function createCleaner(options?: { worker?: Worker | (() => Worker) }): {
  clean(image: Raster | ImageBitmap | Blob, options?: CleanOptions): Promise<CleanResult>;
  close(): void;
};
```

`Bitmap` has the same shape as in `jbig2-encoder`, so a result can be passed on, but the packages do not import each other. Finding the page corners in a photo is not part of this package: the README shows how to do it with `scanic` (MIT).

## `@finsour/pdfslim`

```ts
type PdfInput = Uint8Array | ArrayBuffer | Blob;
type Level = 'lossless' | 'balanced' | 'strong';

interface CompressOptions {
  level?: Level;                      // default 'balanced'
  targetBytes?: number;               // tries stronger settings until the file fits
  images?: ImageOptions;              // overrides of the level: maxPpi, targetPpi, quality
  password?: string;                  // to open an encrypted file; the result stays encrypted
  signed?: 'refuse' | 'allow';        // default 'refuse': any change breaks a signature
  limits?: Partial<Limits>;
  signal?: AbortSignal;
  onProgress?: (progress: { fraction: number; step: 'reading' | 'images' | 'writing' }) => void;
}
interface CompressResult {
  data: Uint8Array;                   // never larger than the input: then it is the input
  originalSize: number; size: number; changed: boolean;
  reachedTarget?: boolean;            // only with targetBytes
  report: { images: { found: number; changed: number; skipped: { reason: SkipReason; count: number }[] }; repaired: boolean };
}
function compressPdf(input: PdfInput, options?: CompressOptions): Promise<CompressResult>;
function inspectPdf(input: PdfInput, options?: { password?: string }): Promise<PdfFacts>; // pages, images, encrypted, signed
class PdfSlimError extends Error { code: 'not-a-pdf' | 'damaged' | 'password-required' | 'wrong-password' | 'unsupported' | 'signed' | 'limit' }

// @finsour/pdfslim/client: the same two functions, run in a worker
function createCompressor(options?: { worker?: Worker | (() => Worker) }): {
  compress(input: PdfInput, options?: CompressOptions): Promise<CompressResult>;
  inspect(input: PdfInput, options?: { password?: string }): Promise<PdfFacts>;
  close(): void;
};
```

Layers, each one importing only from the ones before it:

1. `pdf/`: objects, reading, repair, decryption, writing (object streams, no duplicates).
2. `jpeg/`: the JPEG decoder and encoder.
3. `images/`: samples, resampling, the choice between JPEG, Flate and JBIG2.
4. `placements.ts`: how large each picture is drawn. It only follows `q`, `Q`, `cm`, `Do` and resources.
5. `compress.ts`, `inspect.ts`: the public functions.

A picture is decoded once, also when several strengths are tried for a target size. One picture is in memory at a time.

## Checks

- Unit tests (Vitest) against published vectors and against independent decoders: pdf.js for JBIG2, G4 and PDFs, plus libtiff and PDFium in development.
- Real browsers (Playwright): Chromium, Firefox and WebKit run every package through a bundler and compare the bytes with Node.
- Damaged and random input must give a typed error, never a hang or a crash.
- `npm run size` fails when a package grows past its budget. `npm run check:packages` runs publint and "are the types wrong", then installs the packed files in an empty app.

| Budget, minified and gzipped | Limit |
| --- | --- |
| `jbig2-encoder` | 5 KB |
| `scanclean` | 8 KB |
| `@finsour/pdfslim` | 70 KB |

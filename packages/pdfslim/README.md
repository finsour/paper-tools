# pdfslim

pdfslim makes PDF files smaller in the browser, in a worker or in Node. It resamples and recompresses pictures, turns black and white pictures into JBIG2 or CCITT Group 4, merges identical objects and writes the file compactly. It does not rasterise pages: text, fonts and links stay as they are. The file never has to leave the user's computer.

pdfslim is made by the team behind [FreePDFWorks](https://freepdfworks.com), where it is in use.

## Install

```sh
npm install @finsour/pdfslim
```

## From a file input to a download

`@finsour/pdfslim/client` runs the work in a worker, so the page stays responsive.

```ts
import { createCompressor } from '@finsour/pdfslim/client';

const compressor = createCompressor();
const input = document.querySelector<HTMLInputElement>('input[type=file]')!;

input.addEventListener('change', async () => {
  const file = input.files![0];
  const result = await compressor.compress(file);

  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([result.data as BlobPart], { type: 'application/pdf' }));
  link.download = file.name.replace(/\.pdf$/i, '') + '-small.pdf';
  link.click();
});
```

The default worker is started with `new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })`, which current bundlers understand. You can pass your own: `createCompressor({ worker: () => new MyWorker() })`, where the worker imports `pdfslim/worker`.

## Levels and target size

| Level | Pictures above | Are resampled to | JPEG quality |
| --- | --- | --- | --- |
| `lossless` | never | | |
| `balanced` (default) | 225 ppi | 150 ppi | 0.65 |
| `strong` | 150 ppi | 100 ppi | 0.6 |

All levels turn black and white pictures into JBIG2 or CCITT Group 4 when that is smaller, without changing a pixel. In `balanced` and `strong`, a black and white picture is resampled only when it is more than twice over the limit, and never below 200 ppi.

With a target size, pdfslim tries stronger settings until the file fits, and returns the gentlest one that does:

```ts
const result = await compressor.compress(file, { targetBytes: 500_000 });
if (!result.reachedTarget) {
  // result.data is the smallest file that could be made.
}
```

## Without a worker (and in Node)

```ts
import { readFile, writeFile } from 'node:fs/promises';
import { compressPdf } from '@finsour/pdfslim';

const result = await compressPdf(await readFile('in.pdf'), { level: 'strong' });
await writeFile('out.pdf', result.data);
console.log(result.originalSize, '->', result.size, result.report);
```

The result is never larger than the input. When nothing got smaller, `changed` is false and `data` holds the input's bytes. Before returning a new file, pdfslim opens it again and checks the page count.

## Passwords

A file with only an owner password (restrictions) opens without one. A file that needs a password to open fails with `password-required` or `wrong-password`. The result stays encrypted with the same key and permissions.

```ts
await compressor.compress(file, { password: 'secret' });
```

## Signed files

Any change breaks a digital signature, so a signed file is refused with the code `signed`. Pass `signed: 'allow'` to compress it anyway.

## Cancel and progress

```ts
const controller = new AbortController();
const promise = compressor.compress(file, {
  signal: controller.signal,
  onProgress: ({ fraction, step }) => console.log(step, Math.round(fraction * 100)),
});
controller.abort();
await promise; // rejects with signal.reason
```

## API

| | |
| --- | --- |
| `compressPdf(input, options?)` | `input` is a `Uint8Array`, `ArrayBuffer` or `Blob`. It is not changed. |
| `inspectPdf(input, options?)` | `{ pages, images, encrypted, signed }` |
| `createCompressor({ worker? })` from `@finsour/pdfslim/client` | `compress`, `inspect`, `close` |
| `level` | `'lossless'`, `'balanced'` or `'strong'` |
| `targetBytes` | Largest size wanted |
| `images` | `{ maxPpi?, targetPpi?, quality? }`, overrides of the level |
| `password`, `signed` | See above |
| `limits` | `maxFileBytes`, `maxDecodedBytes`, `maxImageSamples`, `maxObjects` and others, with safe defaults |
| `signal`, `onProgress` | Cancel and progress |
| result | `data`, `originalSize`, `size`, `changed`, `reachedTarget`, `report` |
| `report` | `images.found`, `images.changed`, `images.skipped` (reason and count), `repaired` |

Errors are `PdfSlimError` with one of these codes: `not-a-pdf`, `damaged`, `password-required`, `wrong-password`, `unsupported`, `signed`, `limit`.

## What it does not do

* No font subsetting or merging of different subsets of one font.
* JPEG 2000, JBIG2 and CCITT pictures are left as they are (they are not decoded).
* Pictures in Separation, DeviceN and Lab colour spaces, with a colour-key mask, or with a soft mask that has `/Matte` are left as they are.
* CMYK pictures stay CMYK. No colour conversion.
* Inline pictures are not changed.
* A picture also used in an annotation, pattern, Type 3 glyph or soft mask group has no known size, so it is only changed losslessly.
* Resampled black and white scans can look a little bolder than the original.
* No linearisation ("fast web view"), and a linearised file loses it.
* No removal of metadata, attachments or other content.
* Certificate (public key) encryption is not supported.

PDF/A: for a file that claims PDF/A-1, no object streams are written. XMP metadata is never compressed. This keeps what the rewrite itself could break; pdfslim does not validate PDF/A.

## How it works

1. Reads the file, repairing a broken cross-reference table or stream lengths, and decrypts it.
2. Follows the page content to find how large each picture is drawn.
3. Decodes each picture once and encodes it again at the level's resolution and quality, keeping the result only when it is smaller.
4. Writes the objects that are still used, with duplicates merged, object streams and a compressed cross-reference stream.
5. Opens the result and compares the page count.

## Measured

Node 22 on 4 cores of an Intel Xeon at 2.1 GHz, level `balanced`, 411 public test files. Each result was compared with its original by pypdfium2: extracted text and a 72 dpi grey rendering of the first 8 pages. Run it on your own files with `node bench/compare.mjs <folder>` after `npm run build`.

* 395 files were compressed: 132 MB of input became 85 MB (64 %), two of them signed files compressed with `signed: 'allow'`. 16 files were refused: 14 need a password, 2 are too damaged to open.
* No file had different text or a different page count.
* Median time 3 ms per file, longest 7.7 s.
* Mean pixel difference (0 to 255) was above 1.5 for 5 files, the highest 2.67 on one file and 4.28 on one page.
* The main entry is 46 KB minified and gzipped, including fflate and jbig2-encoder.

## Licence

MIT. Includes character tables derived from RFC 3454 (see `src/pdf/crypt/saslprep-tables.ts`).

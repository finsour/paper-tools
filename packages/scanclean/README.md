# scanclean

scanclean turns a photo of a page into a clean scan, in the browser or in Node. It removes shadows and coloured
light, straightens slanted text, and gives a colour, grey or black-and-white picture. It can also cut a signature or
stamp out of a photo. It is written in TypeScript, has no dependencies, and the core works on plain pixel arrays: no
DOM and no canvas. Nothing leaves the device.

The photo should already be cropped to the page. To find the page in a photo, see [Find the corners first](#find-the-corners-first).

scanclean is made by the team behind [FreePDFWorks](https://freepdfworks.com), where it is in use.

## Install

```sh
npm install scanclean
```

The package is ESM only.

## In a page, with the worker

```ts
import { createCleaner } from 'scanclean/client';

const cleaner = createCleaner();
const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
const canvas = document.querySelector('canvas')!;

input.addEventListener('change', async () => {
  const { image } = await cleaner.clean(input.files![0], { look: 'color' });
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d')!;
  const pixels = context.createImageData(image.width, image.height);
  pixels.data.set(image.data);
  context.putImageData(pixels, 0, 0);
});
```

`clean` accepts a `File` or `Blob`, an `ImageBitmap`, or RGBA pixels such as an `ImageData`. Files are decoded in the
worker, with the camera's EXIF orientation applied. You keep what you pass in: pixels are copied.

The worker starts on the first call. The client creates it with
`new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })`, which common bundlers recognise. If yours
does not, pass your own: `createCleaner({ worker: () => new Worker(url, { type: 'module' }) })`, where `url` points at
`scanclean/worker`.

Pass an `AbortSignal` as `signal` to stop waiting: the promise rejects with `signal.reason`. Call `cleaner.close()`
when you are done.

## Without a worker

`cleanScan` is synchronous and takes RGBA pixels. A large photo takes long enough to freeze a page, so in a browser
prefer the client.

```ts
import { cleanScan } from 'scanclean';

const { image, bitmap, angle, lightChanged } = cleanScan(
  { width, height, data }, // data: Uint8ClampedArray, 4 bytes a pixel
  { look: 'bw' },
);
```

- `image` is RGBA.
- `bitmap` is set with `look: 'bw'`: 1 bit per pixel, most significant bit first, rows padded to whole bytes, 1 = black.
- `angle` is the slant that was taken out, in degrees.
- `lightChanged` says whether the light had to be evened out.

The input is never changed.

## One step at a time

```ts
import { bitmapToRaster, evenLight, measureSlant, rotate, toBlackAndWhite } from 'scanclean';

const lit = evenLight(photo); // the same object if the light is already even
const slant = measureSlant(lit); // degrees, positive when the lines fall to the right
const level = rotate(lit, -slant); // positive degrees turn clockwise
const bitmap = toBlackAndWhite(level, { k: 0.34 });
const preview = bitmapToRaster(bitmap);
```

`rotate` grows the picture so that nothing is cut off and fills the new corners with white.

## Cut out a signature or stamp

Give it a photo cropped to the signature on its paper. The result has a transparent background and is cropped to the
ink.

```ts
import { cutOutInk, ScanError } from 'scanclean';

try {
  const signature = cutOutInk(photo); // the pen's own colour
  const inBlue = cutOutInk(photo, { ink: 'blue', margin: 0.1 });
} catch (error) {
  if (error instanceof ScanError && error.code === 'no-ink') {
    // ask for another photo
  }
}
```

## Find the corners first

scanclean does not find the page inside a photo. [scanic](https://www.npmjs.com/package/scanic) (MIT) does, and also
corrects the perspective. Its `ImageData` output goes straight into scanclean:

```ts
import { scanDocument } from 'scanic';
import { createCleaner } from 'scanclean/client';

const cleaner = createCleaner();

async function scan(img: HTMLImageElement) {
  const found = await scanDocument(img, { mode: 'extract', output: 'imagedata' });
  if (!found.success) return undefined; // let the user crop by hand
  return cleaner.clean(found.output as ImageData);
}
```

## Put the result in a PDF

The `bitmap` of a black-and-white result has the shape that
[jbig2-encoder](https://www.npmjs.com/package/jbig2-encoder) takes:

```ts
import { cleanScan } from 'scanclean';
import { encodeForPdf } from 'jbig2-encoder';

const { bitmap } = cleanScan(photo, { look: 'bw' });
const pdfImage = encodeForPdf(bitmap!); // data, filter and the other entries of a PDF image
```

## API

From `scanclean`:

| Function | Does |
| --- | --- |
| `cleanScan(image, options?)` | Light, tones, slant and, for `bw`, the threshold. Returns `{ image, bitmap?, angle, lightChanged }`. |
| `evenLight(image)` | Removes shadows and coloured light. |
| `measureSlant(image)` | Slant of the text lines, up to 5 degrees either way. 0 without clear lines. |
| `rotate(image, degrees)` | Turns clockwise for positive degrees. |
| `toBlackAndWhite(image, options?)` | Adaptive (Sauvola) threshold, specks removed. |
| `bitmapToRaster(bitmap)` | A bitmap as RGBA pixels. |
| `cutOutInk(image, options?)` | Signature or stamp on a transparent background. |

Options of `cleanScan` and `clean`:

| Option | Default | Meaning |
| --- | --- | --- |
| `look` | `'color'` | `'color'`, `'gray'` or `'bw'` |
| `light` | `true` | even out the light |
| `straighten` | `true` | `true` measures the slant, a number is the slant to take out in degrees, `false` keeps it |
| `bw.window` | by size | side of the threshold window in pixels |
| `bw.k` | `0.34` | higher keeps less faint ink |
| `bw.speck` | by size | dots with fewer pixels are removed, 0 keeps all |
| `signal` | | cancels |

Options of `cutOutInk`: `threshold` (0 to 255, measured by default), `margin` (share of the longer side, default
0.04), `ink` (`'original'`, `'black'` or `'blue'`).

From `scanclean/client`: `createCleaner({ worker? })` with `clean(image, options?)` and `close()`.

Errors are `ScanError` with `code` `'invalid-input'`, `'too-large'` (over 100 megapixels) or `'no-ink'`.

## Limits

- Glare, blur and curled or folded pages are not repaired.
- There is no corner finding or perspective correction.
- Where a shadow has a hard edge, a faint band can remain along it.
- A part of the page that gets less than about 40 % of the light of the brightest paper is taken for a picture and
  stays dark.
- A large light grey area cannot be told from a shadow and may turn white.
- In black and white, photos become dots and patches. Use `color` or `gray` for pages with photos.
- Slant beyond 5 degrees is not corrected.

## Measured

Text recognition. Four synthetic English scans were darkened six ways and read with Tesseract before and after
`cleanScan`. Mean character error rate in percent (lower is better):

| Light on the page | Photo | `gray` | `bw` | `color` |
| --- | --- | --- | --- | --- |
| even | 5.7 | 0.2 | 0.0 | 0.2 |
| from one side | 91.6 | 0.0 | 0.2 | 0.1 |
| from a corner | 2.6 | 0.0 | 0.2 | 0.1 |
| shadow band | 32.2 | 0.0 | 0.1 | 0.1 |
| dim room | 2.4 | 0.1 | 0.1 | 0.1 |
| warm lamp | 100.0 | 0.1 | 0.0 | 0.1 |

These are made-up photos: no glare, blur, curl or real camera. Real photos will do worse.

Time for `cleanScan` with light correction and straightening on a made-up 12.9 megapixel page, Node 22 on a 4-core
cloud machine that was also running other work: `color` 1.4 s, `gray` 0.8 s, `bw` 1.0 s. It was not timed in a
browser or on a phone.

To repeat: `bench/ocr.mjs` and `bench/speed.mjs` in the repository.

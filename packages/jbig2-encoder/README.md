# jbig2-encoder

A small TypeScript encoder for black-and-white pages. It writes lossless JBIG2 (ITU-T T.88), CCITT Group 4 (ITU-T T.6) and multi-page TIFF (TIFF 6.0, Group 4). It is meant for scanned documents that go into a PDF or an archive: the output is small and every pixel is kept. It has no dependencies, needs no WebAssembly, and gives the same bytes in a browser, a worker and Node.

jbig2-encoder is made by the team behind [FreePDFWorks](https://freepdfworks.com), where it is in use.

## Install

```sh
npm install jbig2-encoder
```

## Quick example

```ts
import { toBitmap, encodeJbig2, encodeForPdf } from 'jbig2-encoder';

const context = canvas.getContext('2d')!;
const imageData = context.getImageData(0, 0, canvas.width, canvas.height);

const bitmap = toBitmap(imageData); // Otsu threshold; or { threshold: 128 }
const stream = encodeJbig2(bitmap); // segments for a PDF JBIG2Decode stream
const file = encodeJbig2(bitmap, { container: 'file' }); // a complete .jb2 file
const image = encodeForPdf(bitmap); // the smaller of JBIG2 and Group 4
```

A `Bitmap` is `{ width, height, data }`: 1 bit per pixel, most significant bit first, each row padded to a whole byte, 1 = black. Bits past the width are ignored. No function changes its input.

## In a PDF

`encodeForPdf` returns what the image dictionary needs. With `DeviceGray` both filters show black pixels as black, so no `/Decode` array is needed.

```
<< /Type /XObject /Subtype /Image
   /Width {width} /Height {height}
   /ColorSpace /DeviceGray /BitsPerComponent 1
   /Filter /{filter}                            % JBIG2Decode or CCITTFaxDecode
   /DecodeParms << /K -1 /Columns {width} /Rows {height} >>   % only when decodeParms is set
   /Length {data.length} >>
```

With pdf-lib:

```ts
const image = encodeForPdf(bitmap);
const xObject = pdfDoc.context.stream(image.data, {
  Type: 'XObject',
  Subtype: 'Image',
  Width: image.width,
  Height: image.height,
  ColorSpace: image.colorSpace,
  BitsPerComponent: image.bitsPerComponent,
  Filter: image.filter,
  ...(image.decodeParms && { DecodeParms: image.decodeParms }),
});
const ref = pdfDoc.context.register(xObject);
```

## TIFF

```ts
import { encodeTiff } from 'jbig2-encoder';

const tiff = encodeTiff([firstPage, secondPage], { dpi: 300 });
const blob = new Blob([tiff], { type: 'image/tiff' });
```

## API

| Function | Result |
| --- | --- |
| `toBitmap(image, { threshold? })` | `Bitmap` from 1 (grey) or 4 (RGBA) bytes a pixel. Default `'auto'` (Otsu). Pixels darker than the threshold are black. Transparency is blended on white. |
| `encodeJbig2(bitmap, { container? })` | `'pdf'` (default): embedded segments. `'file'`: a .jb2 file. |
| `encodeG4(bitmap)` | T.6 data ending with EOFB. |
| `encodeTiff(pages, { dpi? })` | TIFF with one Group 4 page per bitmap. Default 300 dpi. |
| `encodeForPdf(bitmap, { codec? })` | `PdfImage`. `codec` is `'smallest'` (default), `'jbig2'` or `'g4'`. |
| `BitmapError` | Thrown with `code` `'invalid-input'` or `'too-large'`. |

## Limits

- Black and white only.
- No lossy symbol mode, on purpose: symbol matching can swap similar characters. The C++ encoder's symbol mode can make smaller files than this library.
- Width and height from 1 to 65535, and at most 2^28 pixels in a page.
- It encodes only. It does not decode.

## Browser support

The code uses ES2022, typed arrays and `Math.clz32`, and no DOM, canvas or WebAssembly. It runs in current browsers, in workers and in Node 20 or newer.

## Comparison

Sizes in bytes, summed over ten scanned pages (150 to 300 dpi) turned black and white with `toBitmap`. Every encoder got the same bitmaps.

| Encoder | Total size |
| --- | --- |
| this library, JBIG2 (`'file'`) | 86,080 |
| jbig2enc, generic mode with TPGD (`jbig2 -d`) | 86,057 |
| jbig2enc, generic mode (`jbig2`) | 84,589 |
| this library, Group 4 | 111,965 |
| libtiff through Pillow, Group 4, same bit polarity | 111,965 |

Time for one 2480 x 3508 page in Node 22 on a 2.1 GHz Xeon (median of 7 runs):

| Page | JBIG2 | Group 4 |
| --- | --- | --- |
| text (a scanned page scaled to A4) | 34 ms | 3 ms |
| all white | 2 ms | 2 ms |
| random noise (worst case) | 194 ms | 130 ms |

## Licence

MIT

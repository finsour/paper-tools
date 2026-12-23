# paper-tools

Three small libraries for working with documents in the browser and in Node. Files are processed on the user's own
device: nothing is uploaded.

| Package | What it does | Input and output |
| --- | --- | --- |
| [`scanclean`](packages/scanclean) | Turns a photo of a page into a clean scan and cuts out signatures | RGBA pixels in, RGBA pixels or a 1-bit bitmap out |
| [`jbig2-encoder`](packages/jbig2-encoder) | Writes black and white pages as lossless JBIG2, CCITT Group 4 or TIFF | a 1-bit bitmap in, bytes out |
| [`@finsour/pdfslim`](packages/pdfslim) | Makes PDF files smaller and keeps their text | a PDF in, a smaller PDF and a report out |

## How they fit together

Each package is useful alone. Together they turn a photo of a page into a small, clean PDF.

```
photo ──> scanclean ──> bitmap ──> jbig2-encoder ──> bytes for a PDF or TIFF
PDF ───────────────────────────────> pdfslim (uses jbig2-encoder) ──> smaller PDF
```

`pdfslim` depends on `jbig2-encoder` and `fflate`. The other two have no dependencies. `scanclean` and `pdfslim` come
with a ready web worker and a small client for it. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run the demo

You need Node 22 or newer.

```sh
npm ci
npm run demo
```

This builds the packages and starts a local page where you can compress a PDF, clean a scan and cut out a signature.
`npm run build && npm run build -w demo` writes a static copy to `demo/dist`, which can be served from any folder.

## Develop

```sh
npm run build          # build the three packages
npm test               # unit tests
npm run test:browser   # tests in Chromium, Firefox and WebKit
```

The other checks and the rules for changes are in [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem,
see [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)

/** Test helpers: bitmap builders and a one page PDF that pdf.js decodes for us. */
import { fileURLToPath } from 'node:url';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Bitmap, PdfImage } from '../src/index.js';

export function makeBitmap(width: number, height: number, black: (x: number, y: number) => boolean): Bitmap {
  const stride = Math.ceil(width / 8);
  const data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (black(x, y)) data[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return { width, height, data };
}

/** Small fixed generator, so that every run tests the same pictures. */
export function randomSource(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function noise(width: number, height: number, density = 0.5, seed = 1): Bitmap {
  const random = randomSource(seed);
  return makeBitmap(width, height, () => random() < density);
}

/** Lines of small blobs with margins, roughly what a page of text looks like. */
export function textPage(width: number, height: number): Bitmap {
  const random = randomSource(7);
  const glyphs = Array.from({ length: 16 }, () => Array.from({ length: 35 }, () => random() < 0.5));
  return makeBitmap(width, height, (x, y) => {
    const line = y % 16;
    const column = x % 7;
    if (line >= 7 || column >= 5 || x < 10 || x > width - 10) return false;
    return glyphs[(Math.floor(x / 7) * 5 + Math.floor(y / 16) * 3) % 16][line * 5 + column];
  });
}

/** The pixels with the unused bits of each row cleared. */
export function cleanBits({ width, height, data }: Bitmap): Uint8Array {
  return makeBitmap(width, height, (x, y) => (data[y * Math.ceil(width / 8) + (x >> 3)] & (0x80 >> (x & 7))) !== 0)
    .data;
}

export function onePagePdf(image: PdfImage): Uint8Array {
  const { width, height, filter, decodeParms, data } = image;
  const parms = decodeParms
    ? `/DecodeParms << /K ${decodeParms.K} /Columns ${decodeParms.Columns} /Rows ${decodeParms.Rows} >>`
    : '';
  const content = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`;
  const objects: (string | Uint8Array)[][] = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R ` +
        '/Resources << /XObject << /Im0 5 0 R >> >> >>',
    ],
    [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray ` +
        `/BitsPerComponent 1 /Filter /${filter} ${parms} /Length ${data.length} >>\nstream\n`,
      data,
      '\nendstream',
    ],
  ];
  const chunks: Buffer[] = [];
  let length = 0;
  const add = (part: string | Uint8Array) => {
    const chunk = Buffer.from(part as Uint8Array);
    chunks.push(chunk);
    length += chunk.length;
  };
  add('%PDF-1.7\n');
  const offsets = objects.map((parts, i) => {
    const offset = length;
    add(`${i + 1} 0 obj\n`);
    parts.forEach(add);
    add('\nendobj\n');
    return offset;
  });
  const xref = length;
  add(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  offsets.forEach((offset) => add(`${String(offset).padStart(10, '0')} 00000 n \n`));
  add(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(chunks));
}

// pdf.js wants forward slashes, also on Windows.
const wasmUrl = fileURLToPath(new URL('../../../node_modules/pdfjs-dist/wasm/', import.meta.url)).replaceAll('\\', '/');

/** Decodes the image with pdf.js and returns it as packed bits, 1 = black. */
export async function decodeWithPdfjs(image: PdfImage): Promise<Uint8Array> {
  const task = getDocument({ data: onePagePdf(image), wasmUrl, verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(1);
    const { fnArray, argsArray } = await page.getOperatorList();
    const at = fnArray.indexOf(OPS.paintImageXObject);
    if (at < 0) throw new Error('pdf.js did not paint the image');
    const id = argsArray[at][0] as string;
    const store = id.startsWith('g_') ? page.commonObjs : page.objs;
    const decoded = await new Promise<{ data: Uint8Array; kind: number }>((resolve) => store.get(id, resolve));
    // Kind 1 is packed grey: a set bit is white.
    if (decoded.kind !== 1) throw new Error(`unexpected image kind ${decoded.kind}`);
    const inverted = decoded.data.map((byte) => ~byte & 0xff);
    return cleanBits({ width: image.width, height: image.height, data: inverted });
  } finally {
    await task.destroy();
  }
}

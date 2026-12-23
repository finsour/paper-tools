import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { createCanvas } from '@napi-rs/canvas';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));

export interface Stream {
  dict: string;
  data: Uint8Array;
}

/** A tiny PDF writer: add objects, get references, build a file with a correct cross-reference table. */
export class Builder {
  private readonly objects: (string | Stream)[] = [];

  /** Reserves a number so that objects can point at each other. */
  reserve(): number {
    return this.objects.push('null');
  }
  set(num: number, object: string | Stream): number {
    this.objects[num - 1] = object;
    return num;
  }
  add(object: string | Stream): number {
    return this.objects.push(object);
  }
  stream(dict: string, data: Uint8Array | string): number {
    return this.add({ dict, data: typeof data === 'string' ? latin1(data) : data });
  }
  flate(dict: string, data: Uint8Array): number {
    return this.stream(`${dict} /Filter /FlateDecode`, new Uint8Array(deflateSync(data)));
  }

  image(width: number, height: number, data: Uint8Array, extra = '/ColorSpace /DeviceRGB /BitsPerComponent 8'): number {
    return this.flate(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} ${extra}`, data);
  }
  jpeg(width: number, height: number, data: Uint8Array, extra: string): number {
    return this.stream(
      `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 /Filter /DCTDecode ${extra}`,
      data,
    );
  }
  font(): number {
    return this.add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  }

  /** A document of the given pages; each page is its resources and content, with optional extra page entries. */
  build(
    pages: { resources: string; content: string; extra?: string }[],
    options: { catalog?: string; version?: string } = {},
  ): Uint8Array {
    const tree = this.reserve();
    const kids = pages.map((page) => {
      const contents = this.stream('', page.content);
      return this.add(
        `<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 612 792] /Resources << ${page.resources} >> /Contents ${contents} 0 R ${page.extra ?? ''} >>`,
      );
    });
    this.set(tree, `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`);
    const root = this.add(`<< /Type /Catalog /Pages ${tree} 0 R ${options.catalog ?? ''} >>`);
    return this.write(root, options.version ?? '1.7');
  }

  private write(root: number, version: string): Uint8Array {
    const chunks: Uint8Array[] = [latin1(`%PDF-${version}\n%\u00e2\u00e3\u00cf\u00d3\n`)];
    let length = chunks[0].length;
    const offsets: number[] = [];
    const push = (c: Uint8Array) => {
      chunks.push(c);
      length += c.length;
    };
    this.objects.forEach((object, i) => {
      offsets.push(length);
      if (typeof object === 'string') push(latin1(`${i + 1} 0 obj\n${object}\nendobj\n`));
      else {
        push(latin1(`${i + 1} 0 obj\n<< ${object.dict} /Length ${object.data.length} >>\nstream\n`));
        push(object.data);
        push(latin1('\nendstream\nendobj\n'));
      }
    });
    const xref = length;
    const table = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
    push(
      latin1(
        `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${offsets.length + 1} /Root ${root} 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
      ),
    );
    const out = new Uint8Array(length);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

export const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
export const asText = (b: Uint8Array): string => Buffer.from(b).toString('latin1');

/** Smooth colour with noise: what a photograph looks like to a compressor. */
export function photo(width: number, height: number, n = 3, seed = 1): Uint8Array {
  const out = new Uint8Array(width * height * n);
  let r = seed;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < n; c++) {
        r = (Math.imul(r, 1103515245) + 12345) >>> 0;
        out[(y * width + x) * n + c] = ((x * (c + 2)) / 3 + (y * (3 - c)) / 2 + ((r >>> 16) % 13)) & 255;
      }
  return out;
}

/** A 1-bit "scanned page": lines of irregular glyph-like blobs. 0 bits are black. */
export function textBitmap(width: number, height: number): Uint8Array {
  const stride = Math.ceil(width / 8);
  const out = new Uint8Array(stride * height).fill(255);
  const hash = (a: number, b: number) => (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) >>> 7;
  for (let y = 80; y < height - 80; y++)
    for (let x = 80; x < width - 80; x++) {
      const [line, column] = [Math.floor(y / 36), Math.floor(x / 16)];
      // Characters of 4 x 6 blocks whose edges wobble, as a scanner's do.
      const wobble = hash(x, y) % 5 === 0 ? 1 : 0;
      const block = Math.floor(((y % 36) + wobble) / 4) * 3 + Math.floor(((x % 16) + wobble) / 3);
      if (y % 36 < 24 && x % 16 < 12 && hash(hash(line, column), block) % 2)
        out[y * stride + (x >> 3)] &= ~(0x80 >> (x & 7));
    }
  return out;
}

/** A page that draws `image` as /Im0 at `width` x `height` points, under a line of text. */
export const drawing = (image: number, width: number, height: number, font?: number) => ({
  resources: `/XObject << /Im0 ${image} 0 R >>${font ? ` /Font << /F1 ${font} 0 R >>` : ''}`,
  content: `q ${width} 0 0 ${height} 20 20 cm /Im0 Do Q${font ? ' BT /F1 14 Tf 30 760 Td (Hello compressed world) Tj ET' : ''}`,
});

// pdf.js wants forward slashes, also on Windows.
const wasmUrl = fileURLToPath(new URL('../../../node_modules/pdfjs-dist/wasm/', import.meta.url)).replaceAll('\\', '/');

const open = (data: Uint8Array, password?: string) =>
  getDocument({ data: data.slice(), password, wasmUrl, verbosity: VerbosityLevel.ERRORS, useSystemFonts: false })
    .promise;

export async function textOf(data: Uint8Array, password?: string): Promise<string[]> {
  const doc = await open(data, password);
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
  }
  return pages;
}

export async function linksOf(data: Uint8Array): Promise<string[]> {
  const doc = await open(data);
  const annotations = await (await doc.getPage(1)).getAnnotations();
  return annotations.map((a) => a.url as string);
}

/** RGBA of a page rendered by pdf.js at `scale`. */
export async function render(data: Uint8Array, page = 1, scale = 0.5, password?: string): Promise<Uint8ClampedArray> {
  const doc = await open(data, password);
  const p = await doc.getPage(page);
  const viewport = p.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await p.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
  return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
}

/** Mean absolute difference of two renderings. */
export function difference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  if (a.length !== b.length) return 255;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

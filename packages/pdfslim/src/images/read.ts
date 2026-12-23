// ISO 32000-2:2020 §8.9.3 (sample data) and §7.4.8 (DCTDecode). The samples of an image as bytes.
import { decodeJpeg } from '../jpeg/decode.js';
import type { PdfDocument } from '../pdf/document.js';
import { decodeStream } from '../pdf/filters/index.js';
import type { PdfStream } from '../pdf/objects.js';
import type { ImageInfo } from './info.js';
import { unpack } from './samples.js';

/** One byte per component: 0..255, except 0/1 for 1-bit gray and stencil images and palette indices for Indexed. */
export interface Samples {
  width: number;
  height: number;
  n: number;
  data: Uint8Array;
}

/** A JPEG's samples with as many components as its colour space has. Gray and RGB convert as readers draw them. */
function matchComponents(samples: Uint8Array, from: number, to: number): Uint8Array {
  if (from === to) return samples;
  const pixels = samples.length / from;
  const out = new Uint8Array(pixels * to);
  if (from === 3 && to === 1)
    for (let i = 0; i < pixels; i++)
      out[i] = Math.round(0.299 * samples[i * 3] + 0.587 * samples[i * 3 + 1] + 0.114 * samples[i * 3 + 2]);
  else if (from === 1 && to === 3)
    for (let i = 0; i < pixels; i++) out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = samples[i];
  else throw new Error('The JPEG does not fit its colour space.');
  return out;
}

/** Throws when the data cannot be decoded. */
export async function readSamples(doc: PdfDocument, stream: PdfStream, info: ImageInfo): Promise<Samples> {
  const encoded = await stream.encoded();
  const n = info.cs?.n ?? 1;
  if (info.jpeg) {
    const data = decodeStream(stream.dict, encoded, { ...doc.limits, keepImageFilters: true });
    const maxPixels = Math.floor(doc.limits.maxImageSamples / n);
    const jpeg = decodeJpeg(data, { colorTransform: info.colorTransform, maxPixels });
    const samples = matchComponents(jpeg.samples, jpeg.components, n);
    return { width: jpeg.width, height: jpeg.height, n, data: samples };
  }
  const { width, height, bpc, cs } = info;
  const data = unpack(decodeStream(stream.dict, encoded, doc.limits), width, height, n, bpc);
  const bilevel = bpc === 1 && (info.stencil || cs?.kind === 'gray');
  if (bpc < 8 && !bilevel && cs?.kind !== 'indexed') {
    const max = (1 << bpc) - 1;
    for (let i = 0; i < data.length; i++) data[i] = Math.round((data[i] * 255) / max);
  }
  return { width, height, n, data };
}

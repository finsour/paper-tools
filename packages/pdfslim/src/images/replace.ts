// ISO 32000-2:2020 §8.9.5 (image dictionaries), §8.9.5.4 (/SMask), §8.9.6 (stencil and explicit masks), §8.6.6.3
// (Indexed). Builds the smaller replacement of one image under one setting, or says why it stays.
import { encodeJpeg } from '../jpeg/encode.js';
import type { SkipReason } from '../types.js';
import type { PdfDocument } from '../pdf/document.js';
import { encodeFlate } from '../pdf/filters/index.js';
import { PdfDict, PdfName, PdfStream } from '../pdf/objects.js';
import { encodeBilevel, type EncodedImage } from './bilevel.js';
import { flateSamples, looksPhotographic, type FlateImage } from './flate-image.js';
import { imageInfo, type ColorSpace, type ImageInfo } from './info.js';
import { readSamples, type Samples } from './read.js';
import { boxResample } from './resample.js';
import { pack } from './samples.js';

export interface Setting {
  /** False for lossless work only: black and white pictures become JBIG2, all others stay. */
  lossy: boolean;
  maxPpi: number;
  targetPpi: number;
  /** JPEG quality, 0.01 to 1. */
  quality: number;
  /** Encode JPEGs again at this quality even when they keep their size. */
  requality: boolean;
}

export interface ImageSource {
  stream: PdfStream;
  info: ImageInfo;
  /** Resolution at the largest placement; 0 when unknown, which rules out resampling. */
  ppi: number;
  encodedLength: number;
  samples: () => Promise<Samples>;
}

export interface Replacement {
  image: PdfStream;
  /** New mask streams; without them the image keeps the ones it names. */
  smask?: PdfStream;
  mask?: PdfStream;
  /** Encoded bytes of the image and the new masks. */
  size: number;
}

/** 1-bit pictures are only resampled when this many times over the limit, and never below this resolution. */
const ONE_BIT_FACTOR = 2;
const ONE_BIT_MIN_PPI = 200;
/** A lossless picture becomes a JPEG only when the JPEG is at most this fraction of the Flate size. */
const LOSSY_GAIN = 0.7;
/** Encoding a JPEG again at the same size must save at least this much to be worth the loss. */
const REQUALITY_GAIN = 0.85;
/** Share of ink at which a resampled 1-bit pixel is inked: below half, so that thin strokes survive averaging. */
const INK_THRESHOLD = 0.35;
const DROPPED_KEYS = ['Filter', 'DecodeParms', 'Length', 'Alternates', 'Thumb'];

const scaled = (n: number, s: number) => Math.max(1, Math.round(n * s));

const cleanDict = (dict: PdfDict): PdfDict => {
  const d = dict.clone();
  for (const key of DROPPED_KEYS) d.delete(key);
  return d;
};

function withFilter(dict: PdfDict, encoded: EncodedImage | FlateImage): PdfStream {
  dict.set('Filter', 'filter' in encoded ? encoded.filter : PdfName.of('FlateDecode'));
  dict.set('DecodeParms', encoded.parms);
  return PdfStream.of(dict, encoded.data);
}

/** The smaller of JBIG2 or CCITT and plain Flate for packed 1-bit rows. */
function smallestBilevel(rows: Uint8Array, width: number, height: number): EncodedImage | FlateImage {
  const coded = encodeBilevel(rows, width, height);
  const flate = encodeFlate(rows);
  return coded.data.length < flate.length ? coded : { data: flate };
}

/** A two-colour palette of pure black and white over a device space, as DeviceGray samples; else undefined. */
function blackAndWhite(cs: ColorSpace | null): [number, number] | undefined {
  if (cs?.kind !== 'indexed' || !cs.deviceBase || cs.base!.kind === 'cmyk') return undefined;
  const { n } = cs.base!;
  const colour = (index: number): number | undefined => {
    const i = Math.min(index, cs.hival!) * n;
    const c = cs.palette!.subarray(i, i + n);
    if (c.length < n) return undefined;
    return c.every((v) => v === 0) ? 0 : c.every((v) => v === 255) ? 1 : undefined;
  };
  const a = colour(0);
  const b = colour(1);
  return a === undefined || b === undefined ? undefined : [a, b];
}

export const isBilevel = (info: ImageInfo): boolean =>
  info.bpc === 1 && (info.stencil || info.cs?.kind === 'gray' || blackAndWhite(info.cs) !== undefined);

async function replaceBilevel(
  doc: PdfDocument,
  source: ImageSource,
  setting: Setting,
): Promise<Replacement | SkipReason> {
  const { info, ppi } = source;
  const palette = blackAndWhite(info.cs);
  const down = setting.lossy && ppi > setting.maxPpi * ONE_BIT_FACTOR;
  const s = down ? Math.min(1, Math.max(setting.targetPpi, ONE_BIT_MIN_PPI) / ppi) : 1;

  const read = await source.samples();
  const { width, height } = read;
  const samples = palette ? read.data.map((v) => palette[v]) : read.data;
  const [w, h] = [scaled(width, s), scaled(height, s)];
  let bits = samples;
  if (s < 1) {
    // Average the ink, then threshold toward ink. Sample 0 is ink unless /Decode is inverted.
    const ink = !palette && info.decode?.[0] === 1 ? 1 : 0;
    const coverage = boxResample(
      samples.map((v) => (v === ink ? 255 : 0)),
      width,
      height,
      1,
      w,
      h,
    );
    bits = coverage.map((v) => (v >= INK_THRESHOLD * 255 ? ink : 1 - ink));
  }

  const dict = cleanDict(source.stream.dict);
  dict.set('Width', w);
  dict.set('Height', h);
  dict.set('BitsPerComponent', 1);
  if (palette) {
    dict.set('ColorSpace', PdfName.of('DeviceGray'));
    dict.delete('Decode');
  }
  const encoded = smallestBilevel(pack(bits, w, h, 1, 1), w, h);
  const replacement: Replacement = { image: withFilter(dict, encoded), size: encoded.data.length };
  const failed = s < 1 ? await addScaledMasks(doc, source.stream.dict, s, replacement) : undefined;
  return failed ?? replacement;
}

/** A soft mask (8-bit gray) or explicit mask (1-bit) resampled by `s`. */
async function scaledMask(
  doc: PdfDocument,
  mask: PdfStream,
  kind: 'smask' | 'mask',
  s: number,
): Promise<PdfStream | SkipReason> {
  if (mask.dict.has('Matte')) return 'unsupported-color';
  const info = await imageInfo(doc, mask.dict, kind);
  if (typeof info === 'string') return info;
  if ((info.cs?.n ?? 1) !== 1) return 'unsupported-color';
  const read = await readSamples(doc, mask, info);
  const data = info.bpc === 1 ? read.data.map((v) => v * 255) : read.data;
  const [w, h] = [scaled(read.width, s), scaled(read.height, s)];
  const small = boxResample(data, read.width, read.height, 1, w, h);
  const dict = cleanDict(mask.dict);
  dict.set('Width', w);
  dict.set('Height', h);
  if (kind === 'mask') {
    dict.set('BitsPerComponent', 1);
    dict.set('ImageMask', true);
    const bits = small.map((v) => (v >= 128 ? 1 : 0));
    return withFilter(dict, smallestBilevel(pack(bits, w, h, 1, 1), w, h));
  }
  dict.set('BitsPerComponent', 8);
  dict.set('ColorSpace', PdfName.of('DeviceGray'));
  return withFilter(dict, flateSamples(small, w, h, 1));
}

/** Resamples the masks of an image along with it. */
async function addScaledMasks(
  doc: PdfDocument,
  dict: PdfDict,
  s: number,
  into: Replacement,
): Promise<SkipReason | undefined> {
  for (const [key, kind] of [
    ['SMask', 'smask'],
    ['Mask', 'mask'],
  ] as const) {
    const mask = await doc.stream(dict.get(key));
    if (!mask) continue;
    const small = await scaledMask(doc, mask, kind, s);
    if (typeof small === 'string') return small;
    into[kind] = small;
    into.size += (await small.encoded()).length;
  }
  return undefined;
}

/** A palette image as samples of its base colour space. */
function expandIndexed(indices: Uint8Array, cs: ColorSpace): Uint8Array {
  const { n } = cs.base!;
  const out = new Uint8Array(indices.length * n);
  for (let i = 0; i < indices.length; i++) {
    const k = Math.min(indices[i], cs.hival!) * n;
    for (let c = 0; c < n; c++) out[i * n + c] = cs.palette![k + c] ?? 0;
  }
  return out;
}

/** Flate size of the whole picture, estimated from up to 256 rows in the middle. */
function estimateFlate(data: Uint8Array, w: number, h: number, n: number): number {
  const rows = Math.min(h, 256);
  const from = Math.floor((h - rows) / 2);
  return (flateSamples(data.subarray(from * w * n, (from + rows) * w * n), w, rows, n).data.length * h) / rows;
}

async function replacePicture(
  doc: PdfDocument,
  source: ImageSource,
  setting: Setting,
): Promise<Replacement | SkipReason> {
  const { info, ppi, stream } = source;
  const { cs } = info;
  const down = ppi > setting.maxPpi;
  const s = down ? Math.min(1, setting.targetPpi / ppi) : 1;
  const hasMask = stream.dict.has('SMask') || stream.dict.has('Mask');
  const deviceLike = cs?.kind === 'gray' || cs?.kind === 'rgb';
  const toJpeg = !info.jpeg && info.bpc === 8 && !hasMask && deviceLike;
  const requality = info.jpeg && setting.requality;
  if (s >= 1 && !toJpeg && !requality) return 'low-resolution';
  // The decode array of an Indexed image maps indices, which no longer exist once the palette is applied.
  if (cs?.kind === 'indexed' && info.decode) return 'unsupported-color';

  const read = await source.samples();
  const { width, height } = read;
  let { n, data } = read;
  const dict = cleanDict(stream.dict);
  if (cs?.kind === 'indexed') {
    // Averaging indices is wrong: average the colours they stand for and store the result in the base space.
    const array = await doc.resolve(stream.dict.get('ColorSpace'));
    if (!Array.isArray(array)) return 'unreadable';
    data = expandIndexed(data, cs);
    n = cs.base!.n;
    dict.set('ColorSpace', array[1]);
    dict.delete('Decode');
  }
  const [w, h] = [scaled(width, s), scaled(height, s)];
  if (w === width && h === height && !toJpeg && !requality) return 'low-resolution';
  dict.set('Width', w);
  dict.set('Height', h);
  dict.set('BitsPerComponent', 8);
  const small = s < 1 ? boxResample(data, width, height, n, w, h) : data;

  // JPEG sources stay JPEG; a lossless one becomes JPEG only when it looks like a photograph and that saves enough.
  const wantJpeg = info.jpeg || (toJpeg && looksPhotographic(small, w, h, n));
  const jpeg = wantJpeg ? encodeJpeg(small, w, h, n as 1 | 3 | 4, { quality: setting.quality }) : undefined;
  // The full deflate is slow: skip it when a sample of rows already shows that the JPEG wins.
  const clearWin = jpeg && (info.jpeg || jpeg.length * 1.5 < estimateFlate(small, w, h, n) * LOSSY_GAIN);
  const flate = clearWin ? undefined : flateSamples(small, w, h, n);
  const useJpeg = jpeg && (!flate || jpeg.length <= flate.data.length * LOSSY_GAIN);
  const image = withFilter(dict, useJpeg ? { data: jpeg, filter: PdfName.of('DCTDecode') } : flate!);
  const size = useJpeg ? jpeg.length : flate!.data.length;
  if (s >= 1 && info.jpeg && size > source.encodedLength * REQUALITY_GAIN) return 'not-smaller';

  const replacement: Replacement = { image, size };
  const failed = s < 1 ? await addScaledMasks(doc, stream.dict, s, replacement) : undefined;
  return failed ?? replacement;
}

/**
 * The replacement of one image, or the reason it stays; undefined when the setting does not touch pictures of its kind.
 * Throws when the samples cannot be decoded.
 */
export async function replaceImage(
  doc: PdfDocument,
  source: ImageSource,
  setting: Setting,
): Promise<Replacement | SkipReason | undefined> {
  if (isBilevel(source.info)) return replaceBilevel(doc, source, setting);
  return setting.lossy ? replacePicture(doc, source, setting) : undefined;
}

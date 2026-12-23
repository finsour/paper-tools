// ISO 32000-2:2020 §8.9.5 (image dictionaries), §8.6 (colour spaces) and §7.4 (filters). What an image dictionary says,
// and whether its samples can be read.
import { isLimit } from '../errors.js';
import type { SkipReason } from '../types.js';
import type { PdfDocument } from '../pdf/document.js';
import { decodeStream } from '../pdf/filters/index.js';
import { PdfName, PdfStream, PdfString, asList, dictOf, type PdfDict, type PdfObject } from '../pdf/objects.js';

export interface ColorSpace {
  kind: 'gray' | 'rgb' | 'cmyk' | 'indexed';
  /** Components per pixel. */
  n: number;
  base?: ColorSpace;
  /** Indexed only: the base space is a device space, so its black and white can be told from the palette. */
  deviceBase?: boolean;
  hival?: number;
  palette?: Uint8Array;
}

const GRAY: ColorSpace = { kind: 'gray', n: 1 };
const RGB: ColorSpace = { kind: 'rgb', n: 3 };
const CMYK: ColorSpace = { kind: 'cmyk', n: 4 };

export interface ImageInfo {
  width: number;
  height: number;
  bpc: number;
  /** Null for a stencil mask. */
  cs: ColorSpace | null;
  stencil: boolean;
  jpeg: boolean;
  /** The /ColorTransform of a JPEG, used when the data has no Adobe segment. */
  colorTransform?: 0 | 1;
  decode?: number[];
}

/** Filters this package can undo. A JPEG must be the last one. */
const PLAIN_FILTERS = new Set(
  'FlateDecode Fl LZWDecode LZW ASCIIHexDecode AHx ASCII85Decode A85 RunLengthDecode RL Crypt'.split(' '),
);
const JPEG_FILTERS = new Set(['DCTDecode', 'DCT']);

async function parseColorSpace(
  doc: PdfDocument,
  value: PdfObject | undefined,
  depth = 0,
): Promise<ColorSpace | undefined> {
  const v = await doc.resolve(value);
  if (depth > 4) return undefined;
  if (v instanceof PdfName) {
    if (v.name === 'DeviceGray' || v.name === 'CalGray') return GRAY;
    if (v.name === 'DeviceRGB' || v.name === 'CalRGB') return RGB;
    return v.name === 'DeviceCMYK' ? CMYK : undefined;
  }
  if (!Array.isArray(v)) return undefined;
  const family = await doc.resolve(v[0]);
  switch (family instanceof PdfName ? family.name : '') {
    case 'CalGray':
      return GRAY;
    case 'CalRGB':
      return RGB;
    case 'ICCBased': {
      const n = await doc.resolve((await doc.stream(v[1]))?.dict.get('N'));
      return n === 1 ? GRAY : n === 3 ? RGB : n === 4 ? CMYK : undefined;
    }
    case 'Indexed': {
      const base = await parseColorSpace(doc, v[1], depth + 1);
      const hival = await doc.resolve(v[2]);
      if (!base || base.kind === 'indexed' || typeof hival !== 'number' || hival < 0 || hival > 255) return undefined;
      const table = await doc.resolve(v[3]);
      let palette: Uint8Array | undefined;
      if (table instanceof PdfString) palette = table.bytes;
      else if (table instanceof PdfStream) {
        try {
          palette = decodeStream(table.dict, await table.encoded(), doc.limits);
        } catch (e) {
          if (isLimit(e)) throw e;
        }
      }
      const baseName = await doc.resolve(v[1]);
      const deviceBase = baseName instanceof PdfName && baseName.name.startsWith('Device');
      return palette && { kind: 'indexed', n: 1, base, deviceBase, hival: Math.floor(hival), palette };
    }
    default:
      return undefined;
  }
}

async function colorTransform(doc: PdfDocument, dict: PdfDict, index: number): Promise<0 | 1 | undefined> {
  const raw = await doc.resolve(dict.get('DecodeParms'));
  const parms = dictOf(Array.isArray(raw) ? await doc.resolve(raw[index]) : raw);
  const v = await doc.resolve(parms?.get('ColorTransform'));
  return v === 0 ? 0 : v === 1 ? 1 : undefined;
}

/** Reads an image (or mask) dictionary; a SkipReason when its samples cannot be read or must not be. */
export async function imageInfo(
  doc: PdfDocument,
  dict: PdfDict,
  kind: 'image' | 'smask' | 'mask' = 'image',
): Promise<ImageInfo | SkipReason> {
  const get = (key: string) => doc.resolve(dict.get(key));
  const width = await get('Width');
  const height = await get('Height');
  if (typeof width !== 'number' || typeof height !== 'number') return 'unreadable';
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return 'unreadable';

  const filters: string[] = [];
  for (const f of asList(await get('Filter'))) {
    const name = await doc.resolve(f);
    if (name instanceof PdfName) filters.push(name.name);
  }
  const codec = filters.findIndex((f) => !PLAIN_FILTERS.has(f));
  const jpeg = codec >= 0;
  if (jpeg && (codec !== filters.length - 1 || !JPEG_FILTERS.has(filters[codec]))) return 'unsupported-filter';

  const stencil = kind === 'mask' || (await get('ImageMask')) === true;
  const declared = await get('BitsPerComponent');
  const bpc = stencil ? 1 : jpeg ? 8 : typeof declared === 'number' ? declared : 8;
  if (![1, 2, 4, 8].includes(bpc)) return 'unsupported-color';

  let cs: ColorSpace | null = null;
  if (!stencil) {
    const parsed = kind === 'smask' ? GRAY : await parseColorSpace(doc, dict.get('ColorSpace'));
    if (!parsed || (jpeg && parsed.kind === 'indexed')) return 'unsupported-color';
    cs = parsed;
  }
  const components = cs?.n ?? 1;
  if (width * height * components > doc.limits.maxImageSamples) return 'too-large';

  let decode: number[] | undefined;
  const array = await get('Decode');
  if (Array.isArray(array)) {
    const values: number[] = [];
    for (const item of array) {
      const n = await doc.resolve(item);
      if (typeof n === 'number') values.push(n);
    }
    if (values.length === components * 2) decode = values;
  }
  const info: ImageInfo = { width, height, bpc, cs, stencil, jpeg, decode };
  if (jpeg) info.colorTransform = await colorTransform(doc, dict, codec);
  return info;
}

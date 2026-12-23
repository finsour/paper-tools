// ISO 32000-2:2020 §7.4 (FlateDecode with PNG and TIFF predictors, LZWDecode, ASCIIHexDecode, ASCII85Decode,
// RunLengthDecode, Crypt). Zlib itself is fflate.
import { zlibSync } from 'fflate';
import { PdfSlimError } from '../../errors.js';
import { DEFAULT_LIMITS } from '../../types.js';
import type { PdfDict, PdfObject } from '../objects.js';
import { inflate, type SizeLimits } from './flate.js';
import { unpredict } from './predictor.js';
import { lzwDecode } from './lzw.js';
import { ascii85Decode, asciiHexDecode, runLengthDecode } from './ascii.js';

export interface DecodeOptions {
  /** Stop before the first image codec (DCTDecode, JPXDecode, JBIG2Decode, CCITTFaxDecode) and return the bytes at that point. */
  keepImageFilters?: boolean;
  /** Largest decoded size in bytes (Limits.maxDecodedBytes); larger output fails with `limit`. */
  maxDecodedBytes?: number;
  /** Largest decoded/encoded ratio once the output passes 1 MB (Limits.maxDecodeRatio). */
  maxDecodeRatio?: number;
}

/** Image codecs this layer never decodes; the data passes through unchanged. */
const IMAGE_FILTERS: ReadonlySet<string> = new Set([
  'DCTDecode',
  'DCT',
  'JPXDecode',
  'JBIG2Decode',
  'CCITTFaxDecode',
  'CCF',
]);

/**
 * Applies the stream's /Filter chain (with /DecodeParms) to `data`. Abbreviated names from inline images (AHx, A85, LZW,
 * Fl, RL) are accepted. Throws `unsupported` on an image codec unless keepImageFilters, `malformed` on corrupt data that
 * cannot be partly recovered (a truncated Flate stream returns what was decoded), and `limit` past the size limits.
 * Decryption happens before this function, so a Crypt filter left here is Identity.
 */
export function decodeStream(dict: PdfDict, data: Uint8Array, opts: DecodeOptions = {}): Uint8Array {
  const lim: SizeLimits = {
    maxDecodedBytes: opts.maxDecodedBytes ?? DEFAULT_LIMITS.maxDecodedBytes,
    maxDecodeRatio: opts.maxDecodeRatio ?? DEFAULT_LIMITS.maxDecodeRatio,
  };
  const filters = asList(dict.get('Filter') ?? dict.get('F'));
  const params = asList(dict.get('DecodeParms') ?? dict.get('DP'));
  let out = data;
  for (let i = 0; i < filters.length; i++) {
    const f = filters[i];
    const name = nameOf(f);
    if (name === undefined) throw new PdfSlimError('damaged', 'A stream has an invalid /Filter.');
    if (IMAGE_FILTERS.has(name)) {
      if (opts.keepImageFilters) return out;
      throw new PdfSlimError('unsupported', `${name} image data is not decoded here.`);
    }
    out = decodeOne(name, out, dictParams(params[i]), lim);
  }
  return out;
}

function decodeOne(name: string, data: Uint8Array, p: Map<string, PdfObject>, lim: SizeLimits): Uint8Array {
  switch (name) {
    case 'FlateDecode':
    case 'Fl':
      return unpredict(inflate(data, lim), predictorParams(p));
    case 'Crypt':
      // Only the Identity crypt filter can remain (§7.4.10).
      return data;
    case 'LZWDecode':
    case 'LZW': {
      const early = p.get('EarlyChange');
      return unpredict(lzwDecode(data, typeof early === 'number' ? early : 1, lim), predictorParams(p));
    }
    case 'ASCIIHexDecode':
    case 'AHx':
      return asciiHexDecode(data, lim);
    case 'ASCII85Decode':
    case 'A85':
      return ascii85Decode(data, lim);
    case 'RunLengthDecode':
    case 'RL':
      return runLengthDecode(data, lim);
    default:
      throw new PdfSlimError('unsupported', `The ${name} filter is not supported.`);
  }
}

function predictorParams(p: Map<string, PdfObject>) {
  const n = (k: string, d: number) => {
    const v = p.get(k);
    return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : d;
  };
  return {
    predictor: n('Predictor', 1),
    colors: n('Colors', 1),
    bitsPerComponent: n('BitsPerComponent', 8),
    columns: n('Columns', 1),
  };
}

// Filter names and parameters come as PdfName / PdfDict instances; read them structurally so this module needs no
// runtime import of ../objects (see the import rule above).
const asList = (v: PdfObject | undefined): PdfObject[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const nameOf = (v: PdfObject): string | undefined =>
  v !== null && typeof v === 'object' && 'name' in v && typeof v.name === 'string' ? v.name : undefined;
function dictParams(v: PdfObject | undefined): Map<string, PdfObject> {
  if (v !== null && typeof v === 'object' && !Array.isArray(v) && 'entries' in v && typeof v.entries === 'function')
    return new Map((v as { entries(): Iterable<[string, PdfObject]> }).entries());
  return new Map();
}

/** zlib-wrapped Deflate, as FlateDecode expects. */
export function encodeFlate(data: Uint8Array, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Uint8Array {
  return zlibSync(data, { level });
}

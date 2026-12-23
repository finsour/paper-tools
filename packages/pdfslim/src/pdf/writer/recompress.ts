// ISO 32000-2:2020 §7.4 (filters). Re-encodes one stream's data as Flate when that is smaller. Lossy and unknown filters
// are never touched.
import { PdfSlimError } from '../../errors.js';
import { ascii85Decode, asciiHexDecode, runLengthDecode } from '../filters/ascii.js';
import { inflate, type SizeLimits } from '../filters/flate.js';
import { encodeFlate } from '../filters/index.js';
import { lzwDecode } from '../filters/lzw.js';
import { PdfDict, PdfName, asList, type PdfStream } from '../objects.js';

export type RecompressMode = 'flate' | 'max';

const ASCII_LAYERS: Record<string, (d: Uint8Array, lim: SizeLimits) => Uint8Array> = {
  ASCIIHexDecode: asciiHexDecode,
  AHx: asciiHexDecode,
  ASCII85Decode: ascii85Decode,
  A85: ascii85Decode,
  RunLengthDecode: runLengthDecode,
  RL: runLengthDecode,
};
const isFlate = (n: string) => n === 'FlateDecode' || n === 'Fl';
const isLzw = (n: string) => n === 'LZWDecode' || n === 'LZW';

export interface Recompressed {
  /** The stream dictionary with the new /Filter and /DecodeParms (references not yet remapped). */
  dict: PdfDict;
  data: Uint8Array;
}

/**
 * The stream re-encoded, or undefined when it stays as it is (not worth it, lossy or unknown filters, external file, or the
 * data cannot be decoded). Leading ASCIIHex/ASCII85/RunLength layers are always removed; an LZW layer becomes Flate with
 * its predictor kept; unfiltered data is deflated; with 'max' Flate data is re-deflated at level 9, predictor kept.
 */
export async function recompressStream(
  stream: PdfStream,
  mode: RecompressMode,
  lim: SizeLimits,
): Promise<Recompressed | undefined> {
  const d = stream.dict;
  if (d.has('F') || d.has('FFilter') || d.has('FDecodeParms')) return undefined; // data in another file
  const type = d.name('Type');
  if (type === 'XRef' || type === 'ObjStm') return undefined;
  if (type === 'Metadata') return undefined; // XMP stays readable without decoding, which PDF/A-1 requires
  const names: string[] = [];
  for (const f of asList(d.get('Filter'))) {
    if (!(f instanceof PdfName) || f.name === 'Crypt') return undefined;
    names.push(f.name);
  }
  const parms = asList(d.get('DecodeParms'));
  let peel = 0;
  while (peel < names.length && ASCII_LAYERS[names[peel]]) peel++;
  const rest = names.slice(peel);
  const level = mode === 'max' ? 9 : 6;
  // Decide before reading anything whether there is work (large DCT/JPX streams are never read).
  const only = rest.length === 1 ? rest[0] : undefined;
  const work =
    peel > 0 || rest.length === 0 || (only !== undefined && (isLzw(only) || (isFlate(only) && mode === 'max')));
  if (!work) return undefined;
  try {
    const enc = await stream.encoded();
    let data = enc;
    for (let i = 0; i < peel; i++) data = ASCII_LAYERS[names[i]](data, lim);
    const restParms = parms.slice(peel);
    const p0 = restParms[0] instanceof PdfDict ? restParms[0] : undefined;
    const out = d.clone();
    out.delete('DecodeParms');
    let result: Uint8Array;
    if (rest.length === 0) {
      if (data.length > lim.maxDecodedBytes) return undefined;
      result = encodeFlate(data, level);
      out.set('Filter', PdfName.of('FlateDecode'));
    } else if (only !== undefined && isLzw(only)) {
      result = encodeFlate(lzwDecode(data, p0?.num('EarlyChange') ?? 1, lim), level);
      out.set('Filter', PdfName.of('FlateDecode'));
      if (p0) {
        const np = p0.clone();
        np.delete('EarlyChange');
        if (np.size > 0) out.set('DecodeParms', np);
      }
    } else if (only !== undefined && isFlate(only)) {
      // The predictor (if any) stays valid because it is applied after inflating; only the deflate layer changes.
      result = mode === 'max' ? encodeFlate(inflate(data, lim), level) : data;
      out.set('Filter', PdfName.of('FlateDecode'));
      if (p0) out.set('DecodeParms', p0);
    } else {
      // Only ASCII/RunLength layers in front of other filters (for example DCT): drop them, keep the rest.
      result = data;
      out.set('Filter', rest.length === 1 ? PdfName.of(rest[0]) : rest.map((n) => PdfName.of(n)));
      const keep = restParms.slice(0, rest.length);
      if (keep.some((x) => x !== null && x !== undefined)) out.set('DecodeParms', rest.length === 1 ? keep[0] : keep);
    }
    if (result.length >= enc.length) return undefined;
    return { dict: out, data: result };
  } catch (e) {
    if (e instanceof PdfSlimError) return undefined; // damaged or over a limit: leave the stream alone
    throw e;
  }
}

// Zlib is fflate. The PDF rules around it: ISO 32000-2:2020 §7.4.4
// (FlateDecode; zlib-wrapped data, tolerating raw Deflate and damaged tails as readers commonly must).
import { Inflate, Unzlib } from 'fflate';
import { PdfSlimError } from '../../errors.js';

export interface SizeLimits {
  maxDecodedBytes: number;
  maxDecodeRatio: number;
}

/** Throws `limit` when `total` decoded bytes from `encoded` input exceed the size or ratio limits. */
export function checkSize(total: number, encoded: number, lim: SizeLimits): void {
  if (total > lim.maxDecodedBytes) throw new PdfSlimError('limit', 'A stream decodes to more data than allowed.');
  if (total > 1 << 20 && total > Math.max(encoded, 1) * lim.maxDecodeRatio)
    throw new PdfSlimError('limit', 'A stream expands too much when decoded.');
}

const zlibHeader = (d: Uint8Array) =>
  d.length >= 2 && (d[0] & 0x0f) === 8 && d[0] >> 4 <= 7 && ((d[0] << 8) | d[1]) % 31 === 0;

/**
 * Inflates FlateDecode data. Streams are decoded incrementally so size limits stop a decompression bomb early. A
 * damaged or truncated stream returns what decoded before the damage; with nothing decodable it throws `malformed`.
 */
export function inflate(data: Uint8Array, lim: SizeLimits): Uint8Array {
  const attempt = (raw: boolean, input: Uint8Array): Uint8Array[] | null => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const s = raw ? new Inflate() : new Unzlib();
    s.ondata = (chunk: Uint8Array) => {
      total += chunk.length;
      checkSize(total, data.length, lim);
      chunks.push(chunk);
    };
    // Push without `final` first: fflate then emits everything decodable, even from a truncated stream; finishing
    // separately means a missing tail or a bad checksum only loses the end, not the whole stream.
    for (const [chunk, final] of [
      [input, false],
      [new Uint8Array(0), true],
    ] as const) {
      try {
        s.push(chunk, final);
      } catch (e) {
        if (e instanceof PdfSlimError) throw e;
        return chunks.length ? chunks : null;
      }
    }
    return chunks.length || input.length === 0 ? chunks : null;
  };
  const chunks = zlibHeader(data)
    ? (attempt(false, data) ?? attempt(true, data.subarray(2)))
    : (attempt(true, data) ?? attempt(false, data));
  if (!chunks) throw new PdfSlimError('damaged', 'A compressed stream could not be decoded.');
  return concat(chunks);
}

export function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

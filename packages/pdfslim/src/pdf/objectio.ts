// ISO 32000-2:2020 §7.3.8 (stream objects: the EOL after "stream", /Length, "endstream"), §7.3.10 (indirect objects).
// Low-level reads of one indirect object at a file offset, and the repair of a wrong stream /Length.
import { PdfSlimError } from '../errors.js';
import type { Limits } from '../types.js';
import { Lexer, isWhite } from './lexer.js';
import { PdfDict, type PdfObject } from './objects.js';
import { DamagedObject, Keyword, parseObject, type ParseOptions } from './parser.js';

export interface RawObject {
  num: number;
  gen: number;
  value: PdfObject;
  /** Estimated source length in bytes (for cache accounting). */
  extent: number;
  /** Present when the dictionary is followed by "stream": the absolute offset of the first data byte. */
  dataStart?: number;
  /** The object was given up as damaged (DamagedObject); value is null. */
  damaged?: true;
}

/** The entry caps of the parser (ParseOptions) for objects of a file, from its Limits. */
export type EntryCaps = Pick<ParseOptions, 'maxEntries' | 'maxDamagedEntries'>;
export const capsOf = (l: Limits): EntryCaps => ({
  maxEntries: l.maxObjectEntries,
  maxDamagedEntries: l.maxDamagedEntries,
});

const MAX_OBJECT_BYTES = 128 * 1024 * 1024;

/** True when `pat` occurs in buf at i. */
export function matchAt(buf: Uint8Array, i: number, pat: string): boolean {
  if (i < 0 || i + pat.length > buf.length) return false;
  for (let k = 0; k < pat.length; k++) if (buf[i + k] !== pat.charCodeAt(k)) return false;
  return true;
}

export function indexOfAscii(buf: Uint8Array, pat: string, from = 0): number {
  const c = pat.charCodeAt(0);
  for (let i = buf.indexOf(c, from); i >= 0; i = buf.indexOf(c, i + 1)) if (matchAt(buf, i, pat)) return i;
  return -1;
}

/**
 * Reads "N G obj <object>" at the absolute offset. Returns undefined when the bytes there are not an object header.
 * Grows the read window until the object (and the token after it) fits, so objects of any size are found.
 */
export function readIndirect(
  file: Uint8Array,
  abs: number,
  maxDepth = 256,
  caps: EntryCaps = {},
): RawObject | undefined {
  if (abs < 0 || abs >= file.length) return undefined;
  for (let n = 4096; ; n *= 4) {
    const buf = file.subarray(abs, abs + n);
    const atEnd = abs + buf.length >= file.length;
    const lex = new Lexer(buf);
    const a = lex.next();
    const b = lex.next();
    const c = lex.next();
    if (
      a.t !== 'num' ||
      !a.int ||
      a.v < 0 ||
      b.t !== 'num' ||
      !b.int ||
      b.v < 0 ||
      b.v > 65535 ||
      c.t !== 'kw' ||
      c.v !== 'obj'
    )
      return undefined;
    if (!atEnd && lex.pos >= buf.length) {
      if (n > MAX_OBJECT_BYTES) throw new PdfSlimError('limit', 'An object is too large.');
      continue;
    }
    let value: PdfObject | Keyword;
    try {
      value = parseObject(lex, { refs: true, maxDepth, ...caps });
    } catch (e) {
      // Given up as damaged: null at once (a larger window would only collect more junk).
      if (e instanceof DamagedObject) return { num: a.v, gen: b.v, value: null, extent: lex.pos, damaged: true };
      if (e instanceof PdfSlimError && e.code === 'damaged') {
        if (!atEnd && n <= MAX_OBJECT_BYTES) continue;
        return { num: a.v, gen: b.v, value: null, extent: lex.pos };
      }
      throw e;
    }
    if (value instanceof Keyword) return { num: a.v, gen: b.v, value: null, extent: lex.pos }; // "5 0 obj endobj"
    const afterObj = lex.pos;
    const next = lex.next();
    if (!atEnd && lex.pos >= buf.length) {
      if (n > MAX_OBJECT_BYTES) throw new PdfSlimError('limit', 'An object is too large.');
      continue;
    }
    const raw: RawObject = { num: a.v, gen: b.v, value, extent: afterObj };
    if (next.t === 'kw' && next.v === 'stream' && value instanceof PdfDict) {
      let p = lex.pos;
      // §7.3.8.1: "stream" is followed by CRLF or LF; a lone CR is tolerated.
      const two = file.subarray(abs + p, abs + p + 2);
      if (two[0] === 0x0d) p += two[1] === 0x0a ? 2 : 1;
      else if (two[0] === 0x0a) p += 1;
      raw.dataStart = abs + p;
    }
    return raw;
  }
}

/** True when "endstream" follows the declared length (after optional white-space). */
export function checkLength(file: Uint8Array, dataStart: number, len: number): boolean {
  if (!Number.isInteger(len) || len < 0 || dataStart + len >= file.length) return false;
  let i = dataStart + len;
  const end = i + 8;
  while (i < end && i < file.length && isWhite(file[i])) i++;
  return matchAt(file, i, 'endstream');
}

/** Finds the data length by searching for "endstream" (or, failing that, "endobj" or the end of the file). */
export function findStreamEnd(file: Uint8Array, dataStart: number): number {
  let at = indexOfAscii(file, 'endstream', dataStart);
  if (at < 0) at = indexOfAscii(file, 'endobj', dataStart);
  if (at < 0) return file.length - dataStart;
  // The end-of-line before the keyword is not part of the data.
  if (at - 2 >= dataStart && file[at - 2] === 0x0d && file[at - 1] === 0x0a) at -= 2;
  else if (at - 1 >= dataStart && (file[at - 1] === 0x0a || file[at - 1] === 0x0d)) at -= 1;
  return at - dataStart;
}

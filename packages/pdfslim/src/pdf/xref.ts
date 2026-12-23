// ISO 32000-2:2020 §7.5.4 (cross-reference tables), §7.5.5 (trailer), §7.5.6 (incremental updates, /Prev), §7.5.8
// (cross-reference streams) and §7.5.8.4 (hybrid files, /XRefStm). The newest entry for an object wins.
import { isLimit, PdfSlimError } from '../errors.js';
import type { Limits } from '../types.js';
import { decodeStream } from './filters/index.js';
import { Lexer } from './lexer.js';
import { PdfDict, PdfName, type PdfObject } from './objects.js';
import { capsOf, checkLength, findStreamEnd, matchAt, readIndirect } from './objectio.js';
import { Keyword, parseObject } from './parser.js';

export type XrefEntry =
  | { t: 0; next: number; gen: number }
  | { t: 1; off: number; gen: number } // off is relative to the header (see XrefResult.base)
  | { t: 2; stm: number; idx: number };

export interface XrefResult {
  entries: Map<number, XrefEntry>;
  /** Newest trailer; keys missing there are filled from older ones. */
  trailer: PdfDict;
}

interface Section {
  entries: Map<number, XrefEntry>;
  trailer: PdfDict;
}

const MAX_SECTIONS = 4096;

function num(o: PdfObject | undefined): number | undefined {
  return typeof o === 'number' && Number.isFinite(o) ? Math.floor(o) : undefined;
}

/** Finds the last "startxref" in the final 2 KB and returns the offset after it. */
export function findStartXref(file: Uint8Array): number | undefined {
  const from = Math.max(0, file.length - 2048);
  const tail = file.subarray(from);
  let at = -1;
  for (let i = tail.length - 9; i >= 0; i--) {
    if (tail[i] === 0x73 && matchAt(tail, i, 'startxref')) {
      at = i;
      break;
    }
  }
  if (at < 0) return undefined;
  const lex = new Lexer(tail, at + 9);
  const t = lex.next();
  return t.t === 'num' && t.v >= 0 ? Math.floor(t.v) : undefined;
}

/** Offsets in the file may be relative to the header. Returns the base (0 or the header position) at which `rel` points at a section. */
export function detectBase(file: Uint8Array, rel: number, headerPos: number): number | undefined {
  for (const base of headerPos === 0 ? [0] : [0, headerPos]) {
    const abs = base + rel;
    if (abs >= file.length) continue;
    const b = file.subarray(abs, abs + 64);
    const lex = new Lexer(b);
    const t = lex.next();
    if (t.t === 'kw' && t.v === 'xref') return base;
    if (t.t === 'num' && t.int) {
      const g = lex.next();
      const o = lex.next();
      if (g.t === 'num' && o.t === 'kw' && o.v === 'obj') return base;
    }
  }
  return undefined;
}

export function readXrefChain(file: Uint8Array, start: number, base: number, limits: Limits): XrefResult {
  const entries = new Map<number, XrefEntry>();
  const trailer = new PdfDict();
  const seen = new Set<number>();
  let off: number | undefined = start;
  while (off !== undefined && seen.size < MAX_SECTIONS) {
    if (seen.has(off)) break; // a /Prev loop
    seen.add(off);
    const sec = readSection(file, off, base, limits, false);
    mergeEntries(entries, sec.entries);
    for (const [k, v] of sec.trailer.entries()) if (!trailer.has(k)) trailer.set(k, v);
    const prev = num(sec.trailer.get('Prev'));
    off = prev !== undefined && prev > 0 ? prev : undefined;
  }
  return { entries, trailer };
}

function mergeEntries(into: Map<number, XrefEntry>, from: Map<number, XrefEntry>): void {
  for (const [n, e] of from) if (!into.has(n)) into.set(n, e);
}

function readSection(file: Uint8Array, rel: number, base: number, limits: Limits, streamOnly: boolean): Section {
  const abs = base + rel;
  if (rel < 0 || abs >= file.length) throw new PdfSlimError('damaged', 'A cross-reference offset is outside the file.');
  const head = file.subarray(abs, abs + 32);
  const lex = new Lexer(head);
  const t = lex.next();
  if (!streamOnly && t.t === 'kw' && t.v === 'xref') return readTable(file, abs + lex.pos, base, limits);
  return readStreamSection(file, abs, limits);
}

function readTable(file: Uint8Array, pos: number, base: number, limits: Limits): Section {
  const tableEntries = new Map<number, XrefEntry>();
  let first = true;
  for (let guard = 0; guard < 1_000_000; guard++) {
    const head = file.subarray(pos, pos + 64);
    const lex = new Lexer(head);
    const a = lex.next();
    if (a.t === 'kw' && a.v === 'trailer') {
      pos += lex.pos;
      break;
    }
    const b = lex.next();
    if (a.t !== 'num' || !a.int || a.v < 0 || b.t !== 'num' || !b.int || b.v < 0)
      throw new PdfSlimError('damaged', 'Bad cross-reference subsection header.');
    const startNum = a.v;
    const count = b.v;
    pos += lex.pos;
    if (startNum + count > limits.maxObjects + 1)
      throw new PdfSlimError('limit', 'The cross-reference table lists too many objects.');
    if (count * 18 > file.length - pos)
      throw new PdfSlimError('damaged', 'A cross-reference subsection is longer than the file.');
    let buf = file.subarray(pos, pos + count * 22 + 64);
    let bufStart = pos;
    let el = new Lexer(buf);
    let parsed = 0;
    let shift = 0;
    while (parsed < count) {
      if (el.pos > buf.length - 64 && bufStart + buf.length < file.length) {
        // Entries were longer than 22 bytes (extra white-space): refill from here.
        bufStart += el.pos;
        buf = file.subarray(bufStart, bufStart + (count - parsed) * 22 + 64);
        el = new Lexer(buf);
      }
      const o = el.next();
      const g = el.next();
      const k = el.next();
      if (o.t !== 'num' || g.t !== 'num' || k.t !== 'kw' || (k.v !== 'n' && k.v !== 'f')) {
        throw new PdfSlimError('damaged', 'Bad cross-reference entry.');
      }
      if (first && parsed === 0 && startNum === 1 && k.v === 'f' && g.v === 65535) shift = -1; // a table whose first subsection starts at 1 by mistake
      const n = startNum + shift + parsed;
      parsed++;
      if (k.v === 'f') tableEntries.set(n, { t: 0, next: Math.floor(o.v), gen: Math.floor(g.v) });
      else if (o.v > 0) tableEntries.set(n, { t: 1, off: Math.floor(o.v), gen: Math.floor(g.v) });
      // an in-use entry with offset 0 is broken: ignore it so an older section (or object recovery) can supply the object
    }
    pos = bufStart + el.pos;
    first = false;
  }
  const lex = new Lexer(file.subarray(pos, pos + 8192));
  let tr: PdfObject | Keyword;
  try {
    tr = parseObject(lex, { refs: true, maxDepth: limits.maxObjectDepth });
  } catch (e) {
    if (isLimit(e)) throw e;
    throw new PdfSlimError('damaged', 'Bad trailer.');
  }
  if (!(tr instanceof PdfDict)) throw new PdfSlimError('damaged', 'The trailer is not a dictionary.');
  const entries = new Map<number, XrefEntry>();
  // Hybrid file (§7.5.8.4): in-use entries of the table, then the stream's entries, then the table's free entries.
  for (const [n, e] of tableEntries) if (e.t !== 0) entries.set(n, e);
  const xs = num(tr.get('XRefStm'));
  if (xs !== undefined && xs > 0) {
    try {
      const sec = readSection(file, xs, base, limits, true);
      mergeEntries(entries, sec.entries);
    } catch (e) {
      if (isLimit(e)) throw e;
      // a broken /XRefStm: the table alone is still usable
    }
  }
  for (const [n, e] of tableEntries) if (!entries.has(n)) entries.set(n, e);
  return { entries, trailer: tr };
}

function readStreamSection(file: Uint8Array, abs: number, limits: Limits): Section {
  const raw = readIndirect(file, abs, limits.maxObjectDepth, capsOf(limits));
  if (!raw || !(raw.value instanceof PdfDict) || raw.dataStart === undefined)
    throw new PdfSlimError('damaged', 'Not a cross-reference stream.');
  const dict = raw.value;
  const w = dict.get('W');
  if (!Array.isArray(w) || w.length < 3 || w.some((x) => typeof x !== 'number' || x < 0 || x > 8))
    throw new PdfSlimError('damaged', 'Bad /W in a cross-reference stream.');
  const [w0, w1, w2] = w as number[];
  const size = num(dict.get('Size')) ?? 0;
  const declared = num(dict.get('Length'));
  let len: number;
  if (declared !== undefined && checkLength(file, raw.dataStart, declared)) len = declared;
  else len = findStreamEnd(file, raw.dataStart);
  const data = decodeStream(dict, file.subarray(raw.dataStart, raw.dataStart + len), {
    maxDecodedBytes: limits.maxDecodedBytes,
    maxDecodeRatio: limits.maxDecodeRatio,
  });
  const indexArr = dict.get('Index');
  const ranges: number[] = [];
  if (Array.isArray(indexArr) && indexArr.length >= 2) {
    for (let i = 0; i + 1 < indexArr.length; i += 2) {
      const s = num(indexArr[i]);
      const c = num(indexArr[i + 1]);
      if (s === undefined || c === undefined || s < 0 || c < 0) throw new PdfSlimError('damaged', 'Bad /Index.');
      ranges.push(s, c);
    }
  } else ranges.push(0, size);
  const rec = w0 + w1 + w2;
  if (rec === 0) throw new PdfSlimError('damaged', 'Empty entries in a cross-reference stream.');
  const entries = new Map<number, XrefEntry>();
  let p = 0;
  const field = (width: number): number => {
    let v = 0;
    for (let i = 0; i < width; i++) v = v * 256 + data[p++];
    return v;
  };
  outer: for (let r = 0; r < ranges.length; r += 2) {
    for (let i = 0; i < ranges[r + 1]; i++) {
      if (p + rec > data.length) break outer;
      const n = ranges[r] + i;
      if (n > limits.maxObjects) throw new PdfSlimError('limit', 'The cross-reference stream lists too many objects.');
      const type = w0 === 0 ? 1 : field(w0);
      const f2 = field(w1);
      const f3 = field(w2);
      if (type === 0) entries.set(n, { t: 0, next: f2, gen: f3 });
      else if (type === 1) entries.set(n, { t: 1, off: f2, gen: f3 });
      else if (type === 2) entries.set(n, { t: 2, stm: f2, idx: f3 });
      // other types are treated as null references (§7.5.8.3)
    }
  }
  if (!(dict.get('Type') instanceof PdfName) && !dict.has('W'))
    throw new PdfSlimError('damaged', 'Not a cross-reference stream.');
  return { entries, trailer: dict };
}

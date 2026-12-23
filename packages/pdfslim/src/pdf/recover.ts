// ISO 32000-2:2020 §7.3.10, §7.5.5, §7.5.8, §7.7.2. Rebuilds the cross-reference data of a damaged file by scanning for
// "N G obj" (the last definition of a number wins), "trailer" dictionaries, cross-reference stream dictionaries and,
// without any /Root, a /Type /Catalog.
import { isLimit, PdfSlimError } from '../errors.js';
import type { Limits } from '../types.js';
import { Lexer, isWhite, isRegular } from './lexer.js';
import { PdfDict, PdfRef } from './objects.js';
import { capsOf, matchAt, readIndirect } from './objectio.js';
import { parseObject } from './parser.js';
import type { XrefEntry } from './xref.js';

export interface ScanResult {
  /** Last definition of each object number (absolute offsets). */
  objs: Map<number, { off: number; gen: number }>;
  /** Every "N G obj" in file order. */
  order: { num: number; off: number; gen: number }[];
  trailerPos: number[];
  xrefMarks: number[];
  catalogMarks: number[];
  objStmMarks: number[];
}

const isDigit = (b: number) => b >= 0x30 && b <= 0x39;

/** One pass over the file collecting object headers and the markers recovery needs. */
export function scanObjects(buf: Uint8Array, maxObjects: number): ScanResult {
  const res: ScanResult = {
    objs: new Map(),
    order: [],
    trailerPos: [],
    xrefMarks: [],
    catalogMarks: [],
    objStmMarks: [],
  };
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c === 0x6f /* o */) {
      if (buf[i + 1] !== 0x62 || buf[i + 2] !== 0x6a) continue;
      const after = i + 3 < buf.length ? buf[i + 3] : 0x20;
      if (isRegular(after)) continue;
      // "N G obj": walk back over optional white-space, the generation, white-space and the number.
      let j = i - 1;
      while (j >= 0 && isWhite(buf[j])) j--;
      const genEnd = j;
      while (j >= 0 && isDigit(buf[j])) j--;
      if (j === genEnd) continue;
      const genStart = j + 1;
      const ws = j;
      while (j >= 0 && isWhite(buf[j])) j--;
      if (j === ws) continue;
      const numEnd = j;
      while (j >= 0 && isDigit(buf[j])) j--;
      if (j === numEnd) continue;
      const numStart = j + 1;
      if (numEnd - numStart > 9 || genEnd - genStart > 4) continue;
      let n = 0;
      for (let k = numStart; k <= numEnd; k++) n = n * 10 + buf[k] - 0x30;
      let g = 0;
      for (let k = genStart; k <= genEnd; k++) g = g * 10 + buf[k] - 0x30;
      // Object 0 heads the free list and is never an object (§7.5.4); numbers past the limit are junk, not objects.
      if (g > 65535 || n === 0 || n > maxObjects) continue;
      const off = numStart;
      res.objs.set(n, { off, gen: g });
      res.order.push({ num: n, off, gen: g });
    } else if (c === 0x74 /* t */) {
      if (
        matchAt(buf, i, 'trailer') &&
        (i === 0 || !isRegular(buf[i - 1])) &&
        (i + 7 >= buf.length || !isRegular(buf[i + 7]))
      )
        res.trailerPos.push(i);
    } else if (c === 0x2f /* / */) {
      const d = buf[i + 1];
      if (d === 0x58 && matchAt(buf, i, '/XRef') && !isRegular(buf[i + 5] ?? 0x20)) res.xrefMarks.push(i);
      else if (d === 0x43 && matchAt(buf, i, '/Catalog') && !isRegular(buf[i + 8] ?? 0x20)) res.catalogMarks.push(i);
      else if (d === 0x4f && matchAt(buf, i, '/ObjStm') && !isRegular(buf[i + 7] ?? 0x20)) res.objStmMarks.push(i);
    }
  }
  return res;
}

export interface Recovered {
  entries: Map<number, XrefEntry>;
  trailer: PdfDict;
  /** Object streams found (their members are added by the document once it can decrypt them). */
  objStms: { num: number; off: number }[];
  /** Objects whose dictionary says /Type /Catalog, newest first. */
  catalogs: PdfRef[];
  scan: ScanResult;
}

/** The last entry of `order` that starts at or before `pos`. */
function enclosing(order: ScanResult['order'], pos: number): { num: number; off: number; gen: number } | undefined {
  let lo = 0;
  let hi = order.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (order[mid].off <= pos) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best >= 0 ? order[best] : undefined;
}

function dictAfter(file: Uint8Array, abs: number, limits: Limits): PdfDict | undefined {
  for (let n = 8192; ; n *= 4) {
    const buf = file.subarray(abs, abs + n);
    const lex = new Lexer(buf);
    try {
      const v = parseObject(lex, { refs: true, maxDepth: limits.maxObjectDepth, ...capsOf(limits) });
      if (!(v instanceof PdfDict)) return undefined;
      if (abs + buf.length < file.length && lex.pos >= buf.length && n < 64 * 1024 * 1024) continue;
      return v;
    } catch (e) {
      if (isLimit(e)) throw e;
      return undefined;
    }
  }
}

export function recoverXref(file: Uint8Array, limits: Limits, scan?: ScanResult): Recovered {
  scan ??= scanObjects(file, limits.maxObjects);
  if (scan.objs.size === 0)
    throw new PdfSlimError('damaged', 'This file does not look like a PDF: no objects were found.');
  const entries = new Map<number, XrefEntry>();
  for (const [n, o] of scan.objs) entries.set(n, { t: 1, off: o.off, gen: o.gen });

  // Candidate trailers, oldest first: "trailer" dictionaries and the dictionaries of cross-reference streams.
  const cands: { pos: number; dict: PdfDict }[] = [];
  for (const pos of scan.trailerPos) {
    const lex = new Lexer(file.subarray(pos + 7, pos + 39));
    lex.skipWhite();
    const d = dictAfter(file, pos + 7 + lex.pos, limits);
    if (d) cands.push({ pos, dict: d });
  }
  const done = new Set<number>();
  for (const m of scan.xrefMarks) {
    const o = enclosing(scan.order, m);
    if (!o || done.has(o.off)) continue;
    done.add(o.off);
    const raw = readIndirect(file, o.off, limits.maxObjectDepth, capsOf(limits));
    if (raw && raw.value instanceof PdfDict && raw.value.name('Type') === 'XRef')
      cands.push({ pos: o.off, dict: raw.value });
  }
  cands.sort((a, b) => a.pos - b.pos);
  const trailer = new PdfDict();
  for (let i = cands.length - 1; i >= 0; i--) {
    const d = cands[i].dict;
    if (!trailer.has('Root') && !d.has('Root')) continue;
    if (!trailer.has('Root')) {
      // The newest trailer that names a /Root is the base; older ones only fill gaps.
      for (const [k, v] of d.entries()) trailer.set(k, v);
    } else for (const [k, v] of d.entries()) if (!trailer.has(k) && k !== 'Prev' && k !== 'XRefStm') trailer.set(k, v);
  }
  for (const k of ['Prev', 'XRefStm', 'Length', 'Filter', 'DecodeParms', 'W', 'Index', 'Type']) trailer.delete(k);

  const catalogs: PdfRef[] = [];
  const seenCat = new Set<number>();
  for (let i = scan.catalogMarks.length - 1; i >= 0; i--) {
    const o = enclosing(scan.order, scan.catalogMarks[i]);
    if (!o || seenCat.has(o.num) || scan.objs.get(o.num)?.off !== o.off) continue;
    seenCat.add(o.num);
    const raw = readIndirect(file, o.off, limits.maxObjectDepth, capsOf(limits));
    if (raw && raw.value instanceof PdfDict && raw.value.name('Type') === 'Catalog')
      catalogs.push(PdfRef.of(o.num, o.gen));
  }

  const objStms: { num: number; off: number }[] = [];
  const seenStm = new Set<number>();
  for (const m of scan.objStmMarks) {
    const o = enclosing(scan.order, m);
    if (!o || seenStm.has(o.off) || scan.objs.get(o.num)?.off !== o.off) continue;
    seenStm.add(o.off);
    const raw = readIndirect(file, o.off, limits.maxObjectDepth, capsOf(limits));
    if (raw && raw.value instanceof PdfDict && raw.value.name('Type') === 'ObjStm')
      objStms.push({ num: o.num, off: o.off });
  }
  return { entries, trailer, objStms, catalogs, scan };
}

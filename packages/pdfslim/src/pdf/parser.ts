// ISO 32000-2:2020 §7.3 (direct objects). Builds PdfObjects from Lexer tokens. Junk inside arrays and dictionaries is
// skipped, and an unterminated array or dictionary ends at the end of the buffer.
import { PdfSlimError } from '../errors.js';
import { Lexer, type Token } from './lexer.js';
import { PdfDict, PdfName, PdfRef, PdfString, type PdfObject } from './objects.js';

export interface ParseOptions {
  /** Recognise "N G R" as references (true in files, false in content streams). */
  refs?: boolean;
  /** Arrays and dictionaries nested deeper than this fail with `limit` (Limits.maxObjectDepth). */
  maxDepth?: number;
  /** Entries one object may hold in all (array elements, dictionary pairs); more fail with `limit` (Limits.maxObjectEntries). */
  maxEntries?: number;
  /** A damaged object (junk where a value or key belongs) with more entries or junk tokens than this throws DamagedObject. */
  maxDamagedEntries?: number;
}

/**
 * An object so damaged that reading on would only collect junk (Limits.maxDamagedEntries). Callers
 * treat the object as null.
 */
export class DamagedObject extends PdfSlimError {
  constructor() {
    super('damaged', 'A damaged object was given up.');
  }
}

/** Counts of one parseObject call. */
interface ParseState {
  entries: number;
  junk: number;
}

function tally(st: ParseState, opts: ParseOptions, junk: boolean): void {
  if (junk) st.junk++;
  else st.entries++;
  if (opts.maxEntries !== undefined && st.entries > opts.maxEntries)
    throw new PdfSlimError('limit', 'An object has too many entries.');
  const cap = opts.maxDamagedEntries;
  if (cap !== undefined && st.junk > 0 && (st.entries > cap || st.junk > cap)) throw new DamagedObject();
}

/** Marker returned for a keyword where an object was expected; callers decide (an operator in content, junk in files). */
export class Keyword {
  constructor(readonly v: string) {}
}

/** Reads the next object. At the end of the buffer throws `malformed`. A keyword other than true/false/null comes back as Keyword. */
export function parseObject(lex: Lexer, opts: ParseOptions = {}): PdfObject | Keyword {
  return parseFrom(lex.next(), lex, opts, 0);
}

/** Like parseObject, starting from a token the caller already read. */
export function parseFrom(
  tok: Token,
  lex: Lexer,
  opts: ParseOptions = {},
  depth = 0,
  st: ParseState = { entries: 0, junk: 0 },
): PdfObject | Keyword {
  const maxDepth = opts.maxDepth ?? 256;
  if (depth > maxDepth) throw new PdfSlimError('limit', 'Objects are nested too deeply.');
  switch (tok.t) {
    case 'num':
      if (opts.refs && tok.int && tok.v >= 0) {
        const save = lex.pos;
        const gen = lex.next();
        if (gen.t === 'num' && gen.int && gen.v >= 0 && gen.v <= 65535) {
          const r = lex.next();
          if (r.t === 'kw' && r.v === 'R' && tok.v <= Number.MAX_SAFE_INTEGER) return PdfRef.of(tok.v, gen.v);
        }
        lex.pos = save;
      }
      return tok.v;
    case 'name':
      return PdfName.of(tok.v);
    case 'str':
      return new PdfString(tok.v, tok.hex);
    case '[': {
      const arr: PdfObject[] = [];
      for (;;) {
        const t = lex.next();
        if (t.t === ']' || t.t === 'eof') return arr;
        const v = parseFrom(t, lex, opts, depth + 1, st);
        tally(st, opts, v instanceof Keyword);
        if (v instanceof Keyword) continue; // junk inside an array
        arr.push(v);
      }
    }
    case '<<': {
      const d = new PdfDict();
      for (;;) {
        const t = lex.next();
        if (t.t === '>>' || t.t === 'eof') return d;
        if (t.t !== 'name') {
          tally(st, opts, true);
          continue; // junk where a key should be
        }
        const save = lex.pos;
        const vt = lex.next();
        if (vt.t === '>>' || vt.t === 'eof') {
          d.set(t.v, null);
          return d;
        }
        const v = parseFrom(vt, lex, opts, depth + 1, st);
        if (v instanceof Keyword) {
          // "/Key endobj" or similar: the dictionary is truncated; leave the keyword for the caller.
          lex.pos = save;
          return d;
        }
        tally(st, opts, false);
        d.set(t.v, v);
      }
    }
    case 'kw':
      if (tok.v === 'true') return true;
      if (tok.v === 'false') return false;
      if (tok.v === 'null') return null;
      return new Keyword(tok.v);
    case 'eof':
      throw new PdfSlimError('damaged', 'Unexpected end of data while reading an object.');
    default:
      // ']', '>>', '{', '}' where an object should start: junk; report it as a keyword so callers can skip it.
      return new Keyword(tok.t);
  }
}

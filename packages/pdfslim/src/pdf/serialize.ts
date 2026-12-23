// ISO 32000-2:2020 §7.2 (lexical conventions) and §7.3 (object syntax), for writing.
import { PdfSlimError } from '../errors.js';
import { PdfDict, PdfName, PdfRef, PdfStream, PdfString, type PdfObject } from './objects.js';

/** A growable byte buffer. */
export class ByteWriter {
  private buf: Uint8Array;
  private len = 0;
  constructor(capacity = 1024) {
    this.buf = new Uint8Array(capacity);
  }
  get length(): number {
    return this.len;
  }
  private room(n: number) {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
  bytes(b: Uint8Array): this {
    this.room(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
    return this;
  }
  /** ASCII text (callers only pass characters below 0x80). */
  ascii(s: string): this {
    this.room(s.length);
    for (let i = 0; i < s.length; i++) this.buf[this.len++] = s.charCodeAt(i) & 0x7f;
    return this;
  }
  byte(b: number): this {
    this.room(1);
    this.buf[this.len++] = b & 0xff;
    return this;
  }
  /** A copy of the written bytes. */
  toBytes(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

/** Integers as integers; reals with at most 6 decimals, no exponent, no trailing zeros (§7.3.3). Non-finite values become 0. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Number.isInteger(n) && Math.abs(n) < 2 ** 53) return String(n);
  let s = n.toFixed(6);
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

const DELIMS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25, 0x23]); // ( ) < > [ ] { } / % #

/**
 * A name with #xx escapes for bytes outside ! to ~ and for delimiters (§7.3.5). Parsed names hold one character per byte
 * (see lexer.ts), so they are written back byte for byte; characters above U+00FF (only from callers) are written as UTF-8.
 */
export function formatName(name: string): string {
  let out = '/';
  const hex = (b: number) => '#' + b.toString(16).padStart(2, '0').toUpperCase();
  for (const ch of name) {
    const c = ch.codePointAt(0)!;
    if (c > 0xff) for (const b of new TextEncoder().encode(ch)) out += hex(b);
    else out += c < 0x21 || c > 0x7e || DELIMS.has(c) ? hex(c) : ch;
  }
  return out;
}

/** A string: literal when every byte is printable ASCII (escaping \ ( and )), hexadecimal otherwise (§7.3.4). */
export function writeString(w: ByteWriter, bytes: Uint8Array, preferHex = false): void {
  const printable = !preferHex && bytes.every((b) => b >= 0x20 && b < 0x7f);
  if (!printable) {
    w.byte(0x3c);
    for (const b of bytes) w.ascii(b.toString(16).padStart(2, '0'));
    w.byte(0x3e);
    return;
  }
  w.byte(0x28);
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) w.byte(0x5c);
    w.byte(b);
  }
  w.byte(0x29);
}

/**
 * Writes a direct object. Streams cannot be written here (they are always indirect; the file writer handles them).
 * `stringFilter` lets the file writer encrypt strings of an indirect object on the way out.
 */
export function writeObject(
  w: ByteWriter,
  obj: PdfObject,
  stringFilter?: (s: PdfString) => Uint8Array,
  depth = 0,
): void {
  if (depth > 256) throw new PdfSlimError('limit', 'Object nesting is too deep to write.');
  if (obj === null) w.ascii('null');
  else if (obj === true) w.ascii('true');
  else if (obj === false) w.ascii('false');
  else if (typeof obj === 'number') w.ascii(formatNumber(obj));
  else if (obj instanceof PdfName) w.ascii(formatName(obj.name));
  else if (obj instanceof PdfString) writeString(w, stringFilter ? stringFilter(obj) : obj.bytes, obj.hex);
  else if (obj instanceof PdfRef) w.ascii(`${obj.num} ${obj.gen} R`);
  else if (Array.isArray(obj)) {
    w.byte(0x5b);
    obj.forEach((v, i) => {
      if (i) w.byte(0x20);
      writeObject(w, v, stringFilter, depth + 1);
    });
    w.byte(0x5d);
  } else if (obj instanceof PdfDict) {
    w.ascii('<<');
    for (const [k, v] of obj.entries()) {
      w.ascii(formatName(k)).byte(0x20);
      writeObject(w, v, stringFilter, depth + 1);
      w.byte(0x20);
    }
    w.ascii('>>');
  } else if (obj instanceof PdfStream) throw new PdfSlimError('damaged', 'A stream cannot be a direct object.');
  else throw new PdfSlimError('damaged', 'Unknown object type.');
}

/** A direct object as bytes. */
export function serialize(obj: PdfObject): Uint8Array {
  const w = new ByteWriter(64);
  writeObject(w, obj);
  return w.toBytes();
}

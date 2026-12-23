// ISO 32000-2:2020 §7.2 (character set, white-space, delimiters, comments) and the token forms of §7.3 (numbers §7.3.3,
// strings §7.3.4, names §7.3.5). Shared by the file parser and the content stream scanner. It never throws on bad bytes:
// junk comes back as keyword tokens.

export type Token =
  | { t: 'num'; v: number; int: boolean }
  | { t: 'name'; v: string }
  | { t: 'str'; v: Uint8Array; hex: boolean }
  /** Keywords and content operators: true, false, null, obj, endobj, stream, R, xref, trailer, BT, Tj, ... and junk. */
  | { t: 'kw'; v: string }
  | { t: '[' | ']' | '<<' | '>>' | '{' | '}' }
  | { t: 'eof' };

const WHITE = new Uint8Array(256);
for (const b of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) WHITE[b] = 1;
const DELIM = new Uint8Array(256);
for (const b of [0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]) DELIM[b] = 1;

export const isWhite = (b: number): boolean => WHITE[b] === 1;
export const isDelim = (b: number): boolean => DELIM[b] === 1;
export const isRegular = (b: number): boolean => WHITE[b] === 0 && DELIM[b] === 0;

const hexVal = (b: number): number =>
  b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;

/** Tokens over buf[start, end). `pos` is public so callers can save, restore and skip (stream data, inline images). */
export class Lexer {
  pos: number;
  constructor(
    readonly buf: Uint8Array,
    start = 0,
    readonly end = buf.length,
  ) {
    this.pos = start;
  }

  /** Skips white-space and comments. */
  skipWhite(): void {
    const { buf, end } = this;
    let p = this.pos;
    while (p < end) {
      const b = buf[p];
      if (WHITE[b]) p++;
      else if (b === 0x25) {
        while (p < end && buf[p] !== 0x0a && buf[p] !== 0x0d) p++;
      } else break;
    }
    this.pos = p;
  }

  /** The next token without consuming it. */
  peek(): Token {
    const save = this.pos;
    const t = this.next();
    this.pos = save;
    return t;
  }

  next(): Token {
    this.skipWhite();
    const { buf, end } = this;
    if (this.pos >= end) return { t: 'eof' };
    const b = buf[this.pos];
    switch (b) {
      case 0x5b:
        this.pos++;
        return { t: '[' };
      case 0x5d:
        this.pos++;
        return { t: ']' };
      case 0x7b:
        this.pos++;
        return { t: '{' };
      case 0x7d:
        this.pos++;
        return { t: '}' };
      case 0x28:
        return this.literal();
      case 0x2f:
        return this.name();
      case 0x3c:
        if (buf[this.pos + 1] === 0x3c) {
          this.pos += 2;
          return { t: '<<' };
        }
        return this.hex();
      case 0x3e:
        if (buf[this.pos + 1] === 0x3e) {
          this.pos += 2;
          return { t: '>>' };
        }
        this.pos++; // a stray '>' is junk
        return { t: 'kw', v: '>' };
      case 0x29:
        this.pos++; // a stray ')' is junk
        return { t: 'kw', v: ')' };
    }
    if (b === 0x2b || b === 0x2d || b === 0x2e || (b >= 0x30 && b <= 0x39)) {
      const n = this.number();
      if (n) return n;
    }
    const start = this.pos;
    let p = start;
    while (p < end && !WHITE[buf[p]] && !DELIM[buf[p]]) p++;
    this.pos = p;
    let s = '';
    for (let i = start; i < p; i++) s += String.fromCharCode(buf[i]);
    return { t: 'kw', v: s };
  }

  /** Numbers (§7.3.3), leniently: "+5", "-.5", "4.", "--5" (as -5), "1.2.3" (as 1.2, the rest is skipped). */
  private number(): Token | null {
    const { buf, end } = this;
    let p = this.pos;
    let neg = false;
    while (p < end && (buf[p] === 0x2b || buf[p] === 0x2d)) {
      if (buf[p] === 0x2d) neg = true;
      p++;
    }
    let int = 0;
    let digits = 0;
    while (p < end && buf[p] >= 0x30 && buf[p] <= 0x39) {
      int = int * 10 + (buf[p] - 0x30);
      digits++;
      p++;
    }
    let frac = 0;
    let scale = 1;
    let isInt = true;
    if (p < end && buf[p] === 0x2e) {
      isInt = false;
      p++;
      while (p < end && buf[p] >= 0x30 && buf[p] <= 0x39) {
        if (scale < 1e15) {
          frac = frac * 10 + (buf[p] - 0x30);
          scale *= 10;
        }
        digits++;
        p++;
      }
    }
    if (digits === 0) return null; // "+", "-", "." alone: a keyword
    // Swallow the rest of a malformed number ("1.2.3", "12-3") so it does not become a separate token.
    while (p < end && isRegular(buf[p]) && (buf[p] === 0x2e || buf[p] === 0x2d || (buf[p] >= 0x30 && buf[p] <= 0x39)))
      p++;
    this.pos = p;
    const v = int + frac / scale;
    return { t: 'num', v: neg ? -v : v, int: isInt };
  }

  /** Literal strings (§7.3.4.2): balanced parentheses, escapes, line continuations; end-of-line markers become LF. */
  private literal(): Token {
    const { buf, end } = this;
    let p = this.pos + 1;
    let depth = 1;
    const out: number[] = [];
    while (p < end) {
      let b = buf[p++];
      if (b === 0x28) depth++;
      else if (b === 0x29) {
        if (--depth === 0) break;
      } else if (b === 0x5c) {
        if (p >= end) break;
        b = buf[p++];
        switch (b) {
          case 0x6e: out.push(0x0a); continue; // \n
          case 0x72: out.push(0x0d); continue; // \r
          case 0x74: out.push(0x09); continue; // \t
          case 0x62: out.push(0x08); continue; // \b
          case 0x66: out.push(0x0c); continue; // \f
          case 0x0d: if (buf[p] === 0x0a) p++; continue; // line continuation
          case 0x0a: continue;
        } // prettier-ignore
        if (b >= 0x30 && b <= 0x37) {
          let v = b - 0x30;
          for (let k = 0; k < 2 && p < end && buf[p] >= 0x30 && buf[p] <= 0x37; k++) v = v * 8 + (buf[p++] - 0x30);
          out.push(v & 0xff);
          continue;
        }
        out.push(b); // \( \) \\ and unknown escapes: the character itself
        continue;
      } else if (b === 0x0d) {
        if (buf[p] === 0x0a) p++;
        b = 0x0a;
      }
      out.push(b);
    }
    this.pos = p;
    return { t: 'str', v: Uint8Array.from(out), hex: false };
  }

  /** Hexadecimal strings (§7.3.4.3): white-space ignored, an odd final digit is followed by 0, other bytes skipped. */
  private hex(): Token {
    const { buf, end } = this;
    let p = this.pos + 1;
    const out: number[] = [];
    let hi = -1;
    while (p < end) {
      const b = buf[p++];
      if (b === 0x3e) break;
      const v = hexVal(b);
      if (v < 0) continue;
      if (hi < 0) hi = v;
      else {
        out.push((hi << 4) | v);
        hi = -1;
      }
    }
    if (hi >= 0) out.push(hi << 4);
    this.pos = p;
    return { t: 'str', v: Uint8Array.from(out), hex: true };
  }

  /**
   * Names (§7.3.5): #xx escapes decoded. The value keeps one character per byte (Latin-1), so every name round-trips
   * byte for byte through formatName(); decode as UTF-8 only for display.
   */
  private name(): Token {
    const { buf, end } = this;
    let p = this.pos + 1;
    let s = '';
    while (p < end && !WHITE[buf[p]] && !DELIM[buf[p]]) {
      const b = buf[p];
      if (b === 0x23 && p + 2 < end) {
        const h = hexVal(buf[p + 1]),
          l = hexVal(buf[p + 2]);
        if (h >= 0 && l >= 0) {
          s += String.fromCharCode((h << 4) | l);
          p += 3;
          continue;
        }
      }
      s += String.fromCharCode(b);
      p++;
    }
    this.pos = p;
    return { t: 'name', v: s };
  }
}

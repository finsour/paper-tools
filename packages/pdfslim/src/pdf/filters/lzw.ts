// ISO 32000-2:2020 §7.4.4 (LZWDecode: variable 9–12 bit codes packed high bit first, clear-table 256,
// end-of-data 257, /EarlyChange).
import { checkSize, concat, type SizeLimits } from './flate.js';

/** Decodes LZW data. Lenient: a corrupt code or missing end marker returns what decoded so far. */
export function lzwDecode(data: Uint8Array, earlyChange: number, lim: SizeLimits): Uint8Array {
  const early = earlyChange === 0 ? 0 : 1;
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const length = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) {
    suffix[i] = i;
    length[i] = 1;
    prefix[i] = -1;
  }
  const chunks: Uint8Array[] = [];
  let buf = new Uint8Array(Math.min(Math.max(data.length * 4, 1024), 1 << 20));
  let n = 0;
  let total = 0;
  const flush = () => {
    chunks.push(buf.subarray(0, n));
    total += n;
    checkSize(total, data.length, lim);
    buf = new Uint8Array(Math.min(Math.max(buf.length, 1 << 16), 1 << 22));
    n = 0;
  };
  let width = 9;
  let next = 258;
  let prev = -1;
  let acc = 0;
  let bits = 0;
  let pos = 0;
  for (;;) {
    while (bits < width && pos < data.length) {
      acc = ((acc << 8) | data[pos++]) & 0xffffff; // at most 24 live bits
      bits += 8;
    }
    if (bits < width) break;
    const code = (acc >>> (bits - width)) & ((1 << width) - 1);
    bits -= width;
    if (code === 256) {
      width = 9;
      next = 258;
      prev = -1;
      continue;
    }
    if (code === 257) break;
    let len: number;
    if (code < next) len = length[code];
    else if (code === next && prev >= 0 && next < 4096) len = length[prev] + 1;
    else break; // corrupt
    if (n + len > buf.length) {
      flush();
      if (len > buf.length) buf = new Uint8Array(len);
    }
    // Write the string back to front by following prefix links.
    let first: number;
    if (code < next) {
      let c = code;
      for (let i = len - 1; i >= 0; i--) {
        buf[n + i] = suffix[c];
        c = prefix[c];
      }
      first = buf[n];
    } else {
      let c = prev;
      for (let i = len - 2; i >= 0; i--) {
        buf[n + i] = suffix[c];
        c = prefix[c];
      }
      first = buf[n];
      buf[n + len - 1] = first;
    }
    n += len;
    if (prev >= 0 && next < 4096) {
      prefix[next] = prev;
      suffix[next] = first;
      length[next] = length[prev] + 1;
      next++;
    }
    prev = code;
    if (next + early >= 1 << width && width < 12) width++;
  }
  chunks.push(buf.subarray(0, n));
  total += n;
  checkSize(total, data.length, lim);
  return concat(chunks);
}

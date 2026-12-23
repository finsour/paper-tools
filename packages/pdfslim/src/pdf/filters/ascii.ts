// ISO 32000-2:2020 §7.4.2 (ASCIIHexDecode), §7.4.3 (ASCII85Decode), §7.4.5 (RunLengthDecode).
import { checkSize, type SizeLimits } from './flate.js';

const isSpace = (b: number) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09 || b === 0x0c || b === 0x00;

export function asciiHexDecode(data: Uint8Array, lim: SizeLimits): Uint8Array {
  const out = new Uint8Array((data.length + 1) >> 1);
  let n = 0;
  let hi = -1;
  for (const b of data) {
    if (b === 0x3e) break;
    const v =
      b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;
    if (v < 0) continue; // white-space and stray bytes
    if (hi < 0) hi = v;
    else {
      out[n++] = (hi << 4) | v;
      hi = -1;
    }
  }
  if (hi >= 0) out[n++] = hi << 4; // an odd final digit counts as followed by 0
  checkSize(n, data.length, lim);
  return out.subarray(0, n);
}

export function ascii85Decode(data: Uint8Array, lim: SizeLimits): Uint8Array {
  // 'z' expands 1 byte to 4, so the worst case is 4x the input.
  const out = new Uint8Array(data.length * 4 + 4);
  let n = 0;
  const group: number[] = [];
  let i = 0;
  while (i < data.length && isSpace(data[i])) i++;
  if (data[i] === 0x3c && data[i + 1] === 0x7e) i += 2; // tolerate a "<~" prefix
  for (; i < data.length; i++) {
    const b = data[i];
    if (b === 0x7e) break;
    if (isSpace(b)) continue;
    if (b === 0x7a && group.length === 0) {
      n += 4; // already zero
      continue;
    }
    if (b < 0x21 || b > 0x75) continue; // stray byte
    group.push(b - 0x21);
    if (group.length === 5) {
      let v = 0;
      for (const g of group) v = v * 85 + g;
      v = Math.min(v, 0xffffffff);
      out[n++] = Math.floor(v / 16777216) & 0xff;
      out[n++] = (v >>> 16) & 0xff;
      out[n++] = (v >>> 8) & 0xff;
      out[n++] = v & 0xff;
      group.length = 0;
    }
  }
  if (group.length > 1) {
    // Partial group: pad with 'u' (84), keep count-1 bytes.
    const count = group.length;
    let v = 0;
    for (let k = 0; k < 5; k++) v = v * 85 + (k < count ? group[k] : 84);
    v = Math.min(v, 0xffffffff);
    const bytes = [Math.floor(v / 16777216) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    for (let k = 0; k < count - 1; k++) out[n++] = bytes[k];
  }
  checkSize(n, data.length, lim);
  return out.subarray(0, n);
}

export function runLengthDecode(data: Uint8Array, lim: SizeLimits): Uint8Array {
  let cap = Math.max(1024, data.length * 2);
  let out = new Uint8Array(cap);
  let n = 0;
  const ensure = (extra: number) => {
    if (n + extra <= cap) return;
    checkSize(n + extra, data.length, lim);
    while (n + extra > cap) cap *= 2;
    const bigger = new Uint8Array(cap);
    bigger.set(out.subarray(0, n));
    out = bigger;
  };
  let i = 0;
  while (i < data.length) {
    const len = data[i++];
    if (len === 128) break;
    if (len < 128) {
      const cnt = Math.min(len + 1, data.length - i);
      ensure(cnt);
      out.set(data.subarray(i, i + cnt), n);
      n += cnt;
      i += cnt;
    } else {
      if (i >= data.length) break;
      const cnt = 257 - len;
      ensure(cnt);
      out.fill(data[i++], n, n + cnt);
      n += cnt;
    }
  }
  checkSize(n, data.length, lim);
  return out.subarray(0, n);
}

// ISO 32000-2:2020 §8.9.3: rows start on a byte boundary; samples of 1, 2, 4 or 8 bits, most significant bit first.

/** Unpacks image rows to one byte per sample (values 0..2^bpc-1). Missing data reads as 0. */
export function unpack(data: Uint8Array, w: number, h: number, n: number, bpc: number): Uint8Array {
  const out = new Uint8Array(w * h * n);
  const stride = Math.ceil((w * n * bpc) / 8);
  const per = w * n;
  for (let r = 0; r < h; r++) {
    const row = r * stride;
    if (row >= data.length) break;
    if (bpc === 8) {
      out.set(data.subarray(row, Math.min(data.length, row + per)), r * per);
      continue;
    }
    const mask = (1 << bpc) - 1;
    for (let i = 0; i < per; i++) {
      const bit = i * bpc;
      const byte = data[row + (bit >> 3)] ?? 0;
      out[r * per + i] = (byte >> (8 - bpc - (bit & 7))) & mask;
    }
  }
  return out;
}

export function pack(s: Uint8Array, w: number, h: number, n: number, bpc: number): Uint8Array {
  const stride = Math.ceil((w * n * bpc) / 8);
  const per = w * n;
  const out = new Uint8Array(stride * h);
  for (let r = 0; r < h; r++) {
    if (bpc === 8) {
      out.set(s.subarray(r * per, (r + 1) * per), r * stride);
      continue;
    }
    for (let i = 0; i < per; i++) {
      const bit = i * bpc;
      out[r * stride + (bit >> 3)] |= s[r * per + i] << (8 - bpc - (bit & 7));
    }
  }
  return out;
}

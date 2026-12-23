// ISO 32000-2:2020 §7.6.3 (RC4 as used by the standard security handler): key scheduling and
// keystream generation of the RC4 stream cipher; encryption and decryption are the same operation.

/** RC4 of `data` with `key` (1 to 256 bytes). Returns a new array. */
export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  const kl = Math.max(1, key.length);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + (key.length ? key[i % kl] : 0)) & 255;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  let j = 0;
  for (let n = 0; n < data.length; n++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

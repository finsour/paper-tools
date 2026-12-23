// FIPS 197 (AES-128 and AES-256) with CBC chaining (ISO 32000-2:2020 §7.6.3). A synchronous implementation: damaged files
// have bad PKCS#7 padding, which WebCrypto rejects, and it serves the many small strings of a file without per-call
// overhead. Large streams use WebCrypto.

const SBOX = new Uint8Array(256);
const INV = new Uint8Array(256);
const TE: Uint32Array[] = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
const TD: Uint32Array[] = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];

// GF(2^8) multiplication modulo x^8 + x^4 + x^3 + x + 1 (FIPS-197 section 4.2).
function gmul(a: number, b: number): number {
  let r = 0;
  while (b) {
    if (b & 1) r ^= a;
    a = (a << 1) ^ (a & 0x80 ? 0x11b : 0);
    b >>= 1;
  }
  return r & 0xff;
}

(function init() {
  // S-box: multiplicative inverse followed by the affine transformation (FIPS-197 section 5.1.1).
  for (let x = 0; x < 256; x++) {
    let inv = 0;
    if (x) for (let y = 1; y < 256; y++) if (gmul(x, y) === 1) inv = y;
    const rot = (v: number, n: number) => ((v << n) | (v >> (8 - n))) & 0xff;
    const s = inv ^ rot(inv, 1) ^ rot(inv, 2) ^ rot(inv, 3) ^ rot(inv, 4) ^ 0x63;
    SBOX[x] = s;
    INV[s] = x;
  }
  const ror = (w: number, n: number) => ((w >>> n) | (w << (32 - n))) >>> 0;
  for (let x = 0; x < 256; x++) {
    const s = SBOX[x];
    const te = ((gmul(s, 2) << 24) | (s << 16) | (s << 8) | gmul(s, 3)) >>> 0;
    const i = INV[x];
    const td = ((gmul(i, 14) << 24) | (gmul(i, 9) << 16) | (gmul(i, 13) << 8) | gmul(i, 11)) >>> 0;
    for (let k = 0; k < 4; k++) {
      TE[k][x] = ror(te, 8 * k);
      TD[k][x] = ror(td, 8 * k);
    }
  }
})();

export interface AesKey {
  readonly rounds: number;
  /** Encryption round keys (4 words per round, rounds + 1 of them). */
  readonly enc: Uint32Array;
  /** Round keys for the equivalent inverse cipher. */
  readonly dec: Uint32Array;
}

const subWord = (w: number) =>
  ((SBOX[w >>> 24] << 24) | (SBOX[(w >>> 16) & 255] << 16) | (SBOX[(w >>> 8) & 255] << 8) | SBOX[w & 255]) >>> 0;

const keyCache = new Map<string, AesKey>();

/** Expands a 16-, 24- or 32-byte key (cached for a few recent keys: files reuse one object key per string). */
export function aesKey(key: Uint8Array): AesKey {
  const id = String.fromCharCode(...key);
  const hit = keyCache.get(id);
  if (hit) return hit;
  const nk = key.length >> 2;
  if (key.length % 4 || nk < 4 || nk > 8) throw new RangeError('bad AES key length');
  const rounds = nk + 6;
  const total = 4 * (rounds + 1);
  const w = new Uint32Array(total);
  for (let i = 0; i < nk; i++)
    w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
  let rcon = 1;
  for (let i = nk; i < total; i++) {
    let t = w[i - 1];
    if (i % nk === 0) {
      t = (subWord(((t << 8) | (t >>> 24)) >>> 0) ^ (rcon << 24)) >>> 0;
      rcon = gmul(rcon, 2);
    } else if (nk > 6 && i % nk === 4) t = subWord(t);
    w[i] = (w[i - nk] ^ t) >>> 0;
  }
  const dec = new Uint32Array(total);
  for (let r = 0; r <= rounds; r++) {
    for (let c = 0; c < 4; c++) {
      const v = w[4 * (rounds - r) + c];
      // InvMixColumns on the middle round keys (equivalent inverse cipher, FIPS-197 section 5.3.5).
      dec[4 * r + c] =
        r === 0 || r === rounds
          ? v
          : (TD[0][SBOX[v >>> 24]] ^
              TD[1][SBOX[(v >>> 16) & 255]] ^
              TD[2][SBOX[(v >>> 8) & 255]] ^
              TD[3][SBOX[v & 255]]) >>>
            0;
    }
  }
  const k: AesKey = { rounds, enc: w, dec };
  if (keyCache.size >= 64) keyCache.delete(keyCache.keys().next().value!);
  keyCache.set(id, k);
  return k;
}

const st = new Uint32Array(4);

function encryptBlock(k: AesKey, s0: number, s1: number, s2: number, s3: number): void {
  const rk = k.enc;
  s0 ^= rk[0];
  s1 ^= rk[1];
  s2 ^= rk[2];
  s3 ^= rk[3];
  let p = 4;
  for (let r = 1; r < k.rounds; r++, p += 4) {
    const t0 = TE[0][s0 >>> 24] ^ TE[1][(s1 >>> 16) & 255] ^ TE[2][(s2 >>> 8) & 255] ^ TE[3][s3 & 255] ^ rk[p];
    const t1 = TE[0][s1 >>> 24] ^ TE[1][(s2 >>> 16) & 255] ^ TE[2][(s3 >>> 8) & 255] ^ TE[3][s0 & 255] ^ rk[p + 1];
    const t2 = TE[0][s2 >>> 24] ^ TE[1][(s3 >>> 16) & 255] ^ TE[2][(s0 >>> 8) & 255] ^ TE[3][s1 & 255] ^ rk[p + 2];
    const t3 = TE[0][s3 >>> 24] ^ TE[1][(s0 >>> 16) & 255] ^ TE[2][(s1 >>> 8) & 255] ^ TE[3][s2 & 255] ^ rk[p + 3];
    s0 = t0;
    s1 = t1;
    s2 = t2;
    s3 = t3;
  }
  st[0] =
    ((SBOX[s0 >>> 24] << 24) | (SBOX[(s1 >>> 16) & 255] << 16) | (SBOX[(s2 >>> 8) & 255] << 8) | SBOX[s3 & 255]) ^
    rk[p];
  st[1] =
    ((SBOX[s1 >>> 24] << 24) | (SBOX[(s2 >>> 16) & 255] << 16) | (SBOX[(s3 >>> 8) & 255] << 8) | SBOX[s0 & 255]) ^
    rk[p + 1];
  st[2] =
    ((SBOX[s2 >>> 24] << 24) | (SBOX[(s3 >>> 16) & 255] << 16) | (SBOX[(s0 >>> 8) & 255] << 8) | SBOX[s1 & 255]) ^
    rk[p + 2];
  st[3] =
    ((SBOX[s3 >>> 24] << 24) | (SBOX[(s0 >>> 16) & 255] << 16) | (SBOX[(s1 >>> 8) & 255] << 8) | SBOX[s2 & 255]) ^
    rk[p + 3];
}

function decryptBlock(k: AesKey, s0: number, s1: number, s2: number, s3: number): void {
  const rk = k.dec;
  s0 ^= rk[0];
  s1 ^= rk[1];
  s2 ^= rk[2];
  s3 ^= rk[3];
  let p = 4;
  for (let r = 1; r < k.rounds; r++, p += 4) {
    const t0 = TD[0][s0 >>> 24] ^ TD[1][(s3 >>> 16) & 255] ^ TD[2][(s2 >>> 8) & 255] ^ TD[3][s1 & 255] ^ rk[p];
    const t1 = TD[0][s1 >>> 24] ^ TD[1][(s0 >>> 16) & 255] ^ TD[2][(s3 >>> 8) & 255] ^ TD[3][s2 & 255] ^ rk[p + 1];
    const t2 = TD[0][s2 >>> 24] ^ TD[1][(s1 >>> 16) & 255] ^ TD[2][(s0 >>> 8) & 255] ^ TD[3][s3 & 255] ^ rk[p + 2];
    const t3 = TD[0][s3 >>> 24] ^ TD[1][(s2 >>> 16) & 255] ^ TD[2][(s1 >>> 8) & 255] ^ TD[3][s0 & 255] ^ rk[p + 3];
    s0 = t0;
    s1 = t1;
    s2 = t2;
    s3 = t3;
  }
  st[0] =
    ((INV[s0 >>> 24] << 24) | (INV[(s3 >>> 16) & 255] << 16) | (INV[(s2 >>> 8) & 255] << 8) | INV[s1 & 255]) ^ rk[p];
  st[1] =
    ((INV[s1 >>> 24] << 24) | (INV[(s0 >>> 16) & 255] << 16) | (INV[(s3 >>> 8) & 255] << 8) | INV[s2 & 255]) ^
    rk[p + 1];
  st[2] =
    ((INV[s2 >>> 24] << 24) | (INV[(s1 >>> 16) & 255] << 16) | (INV[(s0 >>> 8) & 255] << 8) | INV[s3 & 255]) ^
    rk[p + 2];
  st[3] =
    ((INV[s3 >>> 24] << 24) | (INV[(s2 >>> 16) & 255] << 16) | (INV[(s1 >>> 8) & 255] << 8) | INV[s0 & 255]) ^
    rk[p + 3];
}

const word = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
function putWord(b: Uint8Array, o: number, w: number) {
  b[o] = w >>> 24;
  b[o + 1] = (w >>> 16) & 255;
  b[o + 2] = (w >>> 8) & 255;
  b[o + 3] = w & 255;
}

/** AES-CBC encryption without padding; data.length must be a multiple of 16. */
export function cbcEncryptRaw(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const k = aesKey(key);
  const out = new Uint8Array(data.length - (data.length % 16));
  let c0 = word(iv, 0);
  let c1 = word(iv, 4);
  let c2 = word(iv, 8);
  let c3 = word(iv, 12);
  for (let o = 0; o < out.length; o += 16) {
    encryptBlock(k, c0 ^ word(data, o), c1 ^ word(data, o + 4), c2 ^ word(data, o + 8), c3 ^ word(data, o + 12));
    c0 = st[0];
    c1 = st[1];
    c2 = st[2];
    c3 = st[3];
    putWord(out, o, c0);
    putWord(out, o + 4, c1);
    putWord(out, o + 8, c2);
    putWord(out, o + 12, c3);
  }
  return out;
}

/** AES-CBC decryption without padding handling; a trailing partial block is ignored. */
export function cbcDecryptRaw(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
  const k = aesKey(key);
  const out = new Uint8Array(data.length - (data.length % 16));
  let p0 = word(iv, 0);
  let p1 = word(iv, 4);
  let p2 = word(iv, 8);
  let p3 = word(iv, 12);
  for (let o = 0; o < out.length; o += 16) {
    const c0 = word(data, o);
    const c1 = word(data, o + 4);
    const c2 = word(data, o + 8);
    const c3 = word(data, o + 12);
    decryptBlock(k, c0, c1, c2, c3);
    putWord(out, o, st[0] ^ p0);
    putWord(out, o + 4, st[1] ^ p1);
    putWord(out, o + 8, st[2] ^ p2);
    putWord(out, o + 12, st[3] ^ p3);
    p0 = c0;
    p1 = c1;
    p2 = c2;
    p3 = c3;
  }
  return out;
}

/** Encrypts one 16-byte block (ECB), used to forge a padding block for WebCrypto. */
function encryptBlockBytes(key: Uint8Array, block: Uint8Array): Uint8Array {
  return cbcEncryptRaw(key, new Uint8Array(16), block.subarray(0, 16));
}

const LARGE = 256 * 1024;

/**
 * Decrypts the PDF AES form (IV in the first 16 bytes, PKCS#7 padding, damaged padding tolerated). A bad or missing
 * padding keeps the bytes; a length that is not a multiple of 16 loses the partial tail.
 */
export async function aesDecryptPdf(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < 32) return new Uint8Array(0);
  const iv = data.subarray(0, 16);
  const body = data.subarray(16, 16 + ((data.length - 16) & ~15));
  const plain = body.length >= LARGE ? await decryptLarge(key, iv, body) : cbcDecryptRaw(key, iv, body);
  return stripPadding(plain);
}

function stripPadding(plain: Uint8Array): Uint8Array {
  const pad = plain[plain.length - 1];
  if (pad >= 1 && pad <= 16 && pad <= plain.length) return plain.subarray(0, plain.length - pad);
  return plain;
}

/**
 * WebCrypto only decrypts with valid padding. Appending one block we forge so that it decrypts to a full block of
 * padding (0x10 x 16) makes every real block decrypt unconditionally; we then strip the padding ourselves.
 */
async function decryptLarge(key: Uint8Array, iv: Uint8Array, body: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return cbcDecryptRaw(key, iv, body);
  try {
    const last = body.subarray(body.length - 16);
    const pad = new Uint8Array(16);
    for (let i = 0; i < 16; i++) pad[i] = 0x10 ^ last[i];
    const forged = encryptBlockBytes(key, pad);
    const input = new Uint8Array(body.length + 16);
    input.set(body);
    input.set(forged, body.length);
    const ck = await subtle.importKey('raw', key as BufferSource, 'AES-CBC', false, ['decrypt']);
    const out = new Uint8Array(
      await subtle.decrypt({ name: 'AES-CBC', iv: iv as BufferSource }, ck, input as BufferSource),
    );
    return out;
  } catch {
    return cbcDecryptRaw(key, iv, body);
  }
}

/** Encrypts into the PDF AES form: random IV, PKCS#7 padding. */
export function aesEncryptPdf(key: Uint8Array, data: Uint8Array): Uint8Array {
  const iv = new Uint8Array(16);
  globalThis.crypto.getRandomValues(iv);
  const padLen = 16 - (data.length % 16);
  const padded = new Uint8Array(data.length + padLen);
  padded.set(data);
  padded.fill(padLen, data.length);
  const out = new Uint8Array(16 + padded.length);
  out.set(iv);
  out.set(cbcEncryptRaw(key, iv, padded), 16);
  return out;
}

// ISO 32000-2:2020 §7.6: the standard security handler (§7.6.4), revisions 2 to 6 (RC4 40 to 128 bit, AES-128 and
// AES-256) and crypt filters (§7.6.6). SHA-2 comes from WebCrypto; MD5 (RFC 1321), RC4 and AES (FIPS 197) are in this
// folder. A file is read and written back with its own key: no new encryption is made here.
import { PdfSlimError } from '../../errors.js';
import { PdfDict, PdfName, PdfString, type PdfArray, type PdfObject, type PdfRef } from '../objects.js';
import { aesDecryptPdf, aesEncryptPdf, cbcDecryptRaw, cbcEncryptRaw } from './aes.js';
import { md5 } from './md5.js';
import { rc4 } from './rc4.js';

export interface SecurityHandler {
  /** /R of the encryption dictionary. */
  readonly revision: number;
  /** True when the file opened with the empty user password (only an owner password is set). */
  readonly ownerOnly: boolean;
  /** /P permission bits as a signed 32-bit integer. */
  readonly permissions: number;
  decryptString(ref: PdfRef, data: Uint8Array): Promise<Uint8Array>;
  /** `dict` is the stream dictionary: streams with /Type /XRef are never encrypted; a /Crypt filter may select Identity. */
  decryptStream(ref: PdfRef, data: Uint8Array, dict: PdfDict): Promise<Uint8Array>;
  /** For saving: objects are encrypted again with the same key. */
  encryptString(ref: PdfRef, data: Uint8Array): Promise<Uint8Array>;
  encryptStream(ref: PdfRef, data: Uint8Array, dict: PdfDict): Promise<Uint8Array>;
}

type Method = 'none' | 'rc4' | 'aesv2' | 'aesv3';

// The 32-byte password padding string (§7.6.4.3.2, Algorithm 2 step a).
const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00,
  0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

const enc = new TextEncoder();
const EMPTY = new Uint8Array(0);

function concat(...parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const passwordError = (password: string | undefined) =>
  password === undefined
    ? new PdfSlimError('password-required', 'This file needs a password. Pass it as the password option.')
    : new PdfSlimError('wrong-password', 'The password is not correct.');

const eq = (a: Uint8Array, b: Uint8Array, n = Math.max(a.length, b.length)) => {
  if (a.length < n || b.length < n) return false;
  let d = 0;
  for (let i = 0; i < n; i++) d |= a[i] ^ b[i];
  return d === 0;
};

async function sha(bits: 256 | 384 | 512, data: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new PdfSlimError('unsupported', 'This environment has no WebCrypto, which AES-256 files need.');
  return new Uint8Array(await subtle.digest(`SHA-${bits}`, data as BufferSource));
}

/** Passwords for R2 to R4: Latin-1 bytes (characters above U+00FF fall back to UTF-8), padded or cut to 32 bytes. */
function legacyPassword(pw: string): Uint8Array {
  let bytes: Uint8Array;
  if ([...pw].every((c) => c.codePointAt(0)! <= 0xff)) bytes = Uint8Array.from(pw, (c) => c.charCodeAt(0));
  else bytes = enc.encode(pw);
  return padPassword(bytes);
}

function padPassword(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(32);
  const n = Math.min(32, b.length);
  out.set(b.subarray(0, n));
  out.set(PAD.subarray(0, 32 - n), n);
  return out;
}

const utf8Cut = (pw: string) => enc.encode(pw).subarray(0, 127);

/**
 * Passwords for R5 and R6 as UTF-8 cut to 127 bytes (§7.6.4.3.3): the SASLprep form first, then the password as typed when
 * that differs. Readers that skip SASLprep (and files they wrote) still open; when SASLprep refuses the password (a
 * control character, or right-to-left text that ends in a digit) the typed form is the only one. Printable ASCII is its
 * own SASLprep form, so the tables load only for other passwords.
 */
async function modernPasswords(pw: string): Promise<Uint8Array[]> {
  const raw = utf8Cut(pw);
  if (/^[\x20-\x7e]*$/.test(pw)) return [raw];
  const { saslprep } = await import('./saslprep.js');
  const prepared = saslprep(pw);
  if (prepared === undefined) return [raw];
  const p = utf8Cut(prepared);
  return eq(p, raw) ? [raw] : [p, raw];
}

/** Algorithm 2.B (R6): the iterated hash; R5 uses a single SHA-256. `u` is the 48-byte /U for the owner password. */
async function hashR56(r: number, pw: Uint8Array, salt: Uint8Array, u: Uint8Array): Promise<Uint8Array> {
  let k = await sha(256, concat(pw, salt, u));
  if (r < 6) return k;
  for (let i = 0; ;) {
    const unit = concat(pw, k, u);
    const k1 = new Uint8Array(unit.length * 64);
    for (let j = 0; j < 64; j++) k1.set(unit, j * unit.length);
    const e = cbcEncryptRaw(k.subarray(0, 16), k.subarray(16, 32), k1);
    // The first 16 bytes read as a big-endian number mod 3 equal their byte sum mod 3 (256 = 1 mod 3).
    let sum = 0;
    for (let j = 0; j < 16; j++) sum += e[j];
    k = await sha(([256, 384, 512] as const)[sum % 3], e);
    i++;
    if (i >= 64 && e[e.length - 1] <= i - 32) break;
  }
  return k.subarray(0, 32);
}

const bytesOf = (v: PdfObject | undefined): Uint8Array | undefined => (v instanceof PdfString ? v.bytes : undefined);

function methodOf(cf: PdfDict | undefined, name: string | undefined): Method {
  if (name === undefined || name === 'Identity') return 'none';
  const f = cf?.get(name);
  if (!(f instanceof PdfDict)) return 'none';
  switch (f.name('CFM')) {
    case 'V2':
      return 'rc4';
    case 'AESV2':
      return 'aesv2';
    case 'AESV3':
      return 'aesv3';
    default:
      return 'none';
  }
}

class StandardHandler implements SecurityHandler {
  constructor(
    readonly revision: number,
    readonly ownerOnly: boolean,
    readonly permissions: number,
    private readonly encryptMetadata: boolean,
    private readonly key: Uint8Array,
    private readonly cf: PdfDict | undefined,
    private readonly stmMethod: Method,
    private readonly strMethod: Method,
    private readonly effName: string | undefined,
  ) {}

  private objectKey(ref: PdfRef, m: Method): Uint8Array {
    if (m === 'aesv3') return this.key;
    const ext = new Uint8Array(m === 'aesv2' ? 9 : 5);
    ext[0] = ref.num & 255;
    ext[1] = (ref.num >>> 8) & 255;
    ext[2] = (ref.num >>> 16) & 255;
    ext[3] = ref.gen & 255;
    ext[4] = (ref.gen >>> 8) & 255;
    if (m === 'aesv2') ext.set([0x73, 0x41, 0x6c, 0x54], 5); // "sAlT"
    return md5(this.key, ext).subarray(0, Math.min(this.key.length + 5, 16));
  }

  /** The method for a stream: XRef streams and unencrypted metadata are left alone; /Crypt names its own filter. */
  private streamMethod(dict: PdfDict): Method {
    const type = dict.name('Type');
    if (type === 'XRef') return 'none';
    if (type === 'Metadata' && !this.encryptMetadata) return 'none';
    const crypt = cryptFilterName(dict);
    if (crypt !== undefined) return methodOf(this.cf, crypt);
    if (type === 'EmbeddedFile' && this.effName !== undefined) return methodOf(this.cf, this.effName);
    return this.stmMethod;
  }

  private async decrypt(ref: PdfRef, data: Uint8Array, m: Method): Promise<Uint8Array> {
    if (m === 'none') return data;
    const k = this.objectKey(ref, m);
    return m === 'rc4' ? rc4(k, data) : aesDecryptPdf(k, data);
  }

  private async encrypt(ref: PdfRef, data: Uint8Array, m: Method): Promise<Uint8Array> {
    if (m === 'none') return data;
    const k = this.objectKey(ref, m);
    return m === 'rc4' ? rc4(k, data) : aesEncryptPdf(k, data);
  }

  decryptString(ref: PdfRef, data: Uint8Array) {
    return this.decrypt(ref, data, this.strMethod);
  }
  decryptStream(ref: PdfRef, data: Uint8Array, dict: PdfDict) {
    return this.decrypt(ref, data, this.streamMethod(dict));
  }
  encryptString(ref: PdfRef, data: Uint8Array) {
    return this.encrypt(ref, data, this.strMethod);
  }
  encryptStream(ref: PdfRef, data: Uint8Array, dict: PdfDict) {
    return this.encrypt(ref, data, this.streamMethod(dict));
  }
}

/** The crypt filter a stream asks for: a /Crypt entry in /Filter selects /DecodeParms /Name (default Identity). */
function cryptFilterName(dict: PdfDict): string | undefined {
  const one = (v: PdfObject | undefined): PdfObject[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const filters = one(dict.get('Filter') ?? dict.get('F'));
  const i = filters.findIndex((f) => f instanceof PdfName && f.name === 'Crypt');
  if (i < 0) return undefined;
  const p = one(dict.get('DecodeParms') ?? dict.get('DP'))[i];
  return p instanceof PdfDict ? (p.name('Name') ?? 'Identity') : 'Identity';
}

/**
 * Opens the standard security handler of a file. `encrypt` is the resolved /Encrypt dictionary (its strings are not
 * encrypted), `id` the trailer's /ID array. Tries `password` as the user password, then as the owner password; with no
 * password, tries the empty user password. Throws `password` when a user password is needed or wrong, `encrypted` for a
 * handler other than /Standard or an unknown /V or /R.
 */
export async function openSecurityHandler(
  encrypt: PdfDict,
  id: PdfArray | undefined,
  password: string | undefined,
): Promise<SecurityHandler> {
  const filter = encrypt.name('Filter');
  if (filter !== undefined && filter !== 'Standard')
    throw new PdfSlimError('unsupported', `The ${filter} security handler is not supported.`);
  if (filter === undefined && (encrypt.has('SubFilter') || encrypt.has('Recipients')))
    throw new PdfSlimError('unsupported', 'Public-key encryption is not supported.');
  const v = encrypt.num('V') ?? 0;
  const r = encrypt.num('R') ?? 0;
  if (![1, 2, 4, 5].includes(v)) throw new PdfSlimError('unsupported', `Encryption version ${v} is not supported.`);
  if (v === 5 ? r !== 5 && r !== 6 : r < 2 || r > 4)
    throw new PdfSlimError('unsupported', `Encryption revision ${r} is not supported.`);
  const o = bytesOf(encrypt.get('O'));
  const u = bytesOf(encrypt.get('U'));
  if (!o || !u || o.length < 32 || u.length < 32)
    throw new PdfSlimError('unsupported', 'The encryption dictionary is incomplete.');
  const permissions = (encrypt.num('P') ?? 0) | 0;
  const cf = encrypt.get('CF') instanceof PdfDict ? (encrypt.get('CF') as PdfDict) : undefined;

  let stm: Method = 'rc4';
  let str: Method = 'rc4';
  let keyLen = 5;
  let eff: string | undefined;
  if (v >= 4) {
    stm = methodOf(cf, encrypt.name('StmF'));
    str = methodOf(cf, encrypt.name('StrF'));
    eff = encrypt.name('EFF');
    const methods = [stm, str];
    if (v === 5 && methods.some((m) => m === 'rc4' || m === 'aesv2'))
      throw new PdfSlimError('unsupported', 'This crypt filter does not fit encryption version 5.');
    if (v === 4 && methods.some((m) => m === 'aesv3'))
      throw new PdfSlimError('unsupported', 'This crypt filter does not fit encryption version 4.');
    keyLen = v === 5 ? 32 : 16;
  } else if (v === 2 || (v === 1 && r === 3)) {
    const bits = encrypt.num('Length') ?? 40;
    keyLen = Math.min(16, Math.max(5, Math.floor(bits / 8)));
  }
  const encryptMetadata = v >= 4 && encrypt.get('EncryptMetadata') === false ? false : true;

  const ownerOnlyOpen = (key: Uint8Array, ownerOnly: boolean) =>
    new StandardHandler(r, ownerOnly, permissions, encryptMetadata, key, cf, stm, str, eff);

  if (r >= 5) {
    const oe = bytesOf(encrypt.get('OE'));
    const ue = bytesOf(encrypt.get('UE'));
    if (u.length < 48 || o.length < 48 || !oe || !ue || oe.length < 32 || ue.length < 32)
      throw new PdfSlimError('unsupported', 'The encryption dictionary is incomplete.');
    const u48 = u.subarray(0, 48);
    const tryUser = async (pw: Uint8Array) => {
      if (!eq(await hashR56(r, pw, u.subarray(32, 40), EMPTY), u.subarray(0, 32), 32)) return undefined;
      const ik = await hashR56(r, pw, u.subarray(40, 48), EMPTY);
      return cbcDecryptRaw(ik, new Uint8Array(16), ue.subarray(0, 32));
    };
    const tryOwner = async (pw: Uint8Array) => {
      if (!eq(await hashR56(r, pw, o.subarray(32, 40), u48), o.subarray(0, 32), 32)) return undefined;
      const ik = await hashR56(r, pw, o.subarray(40, 48), u48);
      return cbcDecryptRaw(ik, new Uint8Array(16), oe.subarray(0, 32));
    };
    const candidates = await modernPasswords(password ?? '');
    for (const pw of candidates) {
      const asUser = await tryUser(pw);
      if (asUser) return ownerOnlyOpen(asUser, (password ?? '') === '');
    }
    // Without a password only the empty user password is tried: the file asks every reader for one otherwise.
    for (const pw of password === undefined ? [] : candidates) {
      const asOwner = await tryOwner(pw);
      if (asOwner) return ownerOnlyOpen(asOwner, false);
    }
    throw passwordError(password);
  }

  // R2 to R4. Algorithm 2: the file key from a padded user password.
  const id0 = id && id[0] instanceof PdfString ? id[0].bytes : EMPTY;
  const n = r === 2 ? 5 : keyLen;
  const fileKey = (padded: Uint8Array): Uint8Array => {
    const p = new Uint8Array(4);
    new DataView(p.buffer).setInt32(0, permissions, true);
    let h = md5(
      padded,
      o.subarray(0, 32),
      p,
      id0,
      r >= 4 && !encryptMetadata ? new Uint8Array([255, 255, 255, 255]) : EMPTY,
    );
    if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
    return h.subarray(0, n);
  };
  // Algorithms 4 and 5: the /U value for that key, compared in full (R2) or on 16 bytes (R3 and later).
  const userMatches = (key: Uint8Array): boolean => {
    if (r === 2) return eq(rc4(key, PAD), u.subarray(0, 32), 32);
    let x = rc4(key, md5(PAD, id0));
    for (let i = 1; i <= 19; i++)
      x = rc4(
        key.map((b) => b ^ i),
        x,
      );
    return eq(x, u.subarray(0, 16), 16);
  };
  const tryUserLegacy = (padded: Uint8Array) => {
    const key = fileKey(padded);
    return userMatches(key) ? key : undefined;
  };
  // Algorithm 7: the owner password recovers the (padded) user password from /O.
  const tryOwnerLegacy = (pw: string) => {
    let h = md5(legacyPassword(pw));
    if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h);
    const ok = h.subarray(0, n);
    let userPad = o.subarray(0, 32);
    if (r === 2) userPad = rc4(ok, userPad);
    else
      for (let i = 19; i >= 0; i--)
        userPad = rc4(
          ok.map((b) => b ^ i),
          userPad,
        );
    return tryUserLegacy(userPad);
  };

  const pw = password ?? '';
  const asUser = tryUserLegacy(legacyPassword(pw));
  if (asUser) return ownerOnlyOpen(asUser, pw === '');
  const asOwner = password === undefined ? undefined : tryOwnerLegacy(pw);
  if (asOwner) return ownerOnlyOpen(asOwner, false);
  throw passwordError(password);
}

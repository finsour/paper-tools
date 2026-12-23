// ISO 32000-2:2020 §7.3.10 (indirect objects), §7.5.7 (object streams), §7.6 (decrypting objects as they are loaded).
// The object store of one file: loads objects on demand, keeps them in a byte-budgeted LRU (unchanged objects can always
// be read again), and repairs wrong offsets and stream lengths.
import { isLimit, PdfSlimError } from '../errors.js';
import type { Limits } from '../types.js';
import { SizedLru } from './cache.js';
import type { SecurityHandler } from './crypt/index.js';
import { decodeStream } from './filters/index.js';
import { Lexer } from './lexer.js';
import { PdfDict, PdfRef, PdfStream, type PdfObject } from './objects.js';
import { capsOf, checkLength, findStreamEnd, readIndirect, type EntryCaps, type RawObject } from './objectio.js';
import { DamagedObject, Keyword, parseObject } from './parser.js';
import { scanObjects, type ScanResult } from './recover.js';
import { mapStrings } from './refs.js';
import type { XrefEntry } from './xref.js';

interface ObjStm {
  data: Uint8Array;
  first: number;
  /** Object number -> offset (relative to /First). */
  index: Map<number, number>;
  nums: number[];
}

/** How many objects needed repairing, by object number (so objects read again after cache eviction count once). */
export interface StoreRepairs {
  /** Found by scanning the file because the cross-reference offset was wrong. */
  offsets: Set<number>;
  /** Streams whose /Length was wrong or missing. */
  lengths: Set<number>;
  /** Given up as damaged and read as null. */
  damaged: Set<number>;
}

export class Store {
  handler: SecurityHandler | undefined;
  encryptNum: number | undefined;
  readonly repairs: StoreRepairs = { offsets: new Set(), lengths: new Set(), damaged: new Set() };
  private readonly caps: EntryCaps;
  private readonly cache: SizedLru<number, { obj: PdfObject | undefined }>;
  private readonly stmCache: SizedLru<number, ObjStm>;
  private scanMemo: ScanResult | undefined;
  /** Streams being built: references back to them (through /Filter, /Length ...) are not followed. */
  private readonly building = new Set<number>();

  constructor(
    readonly file: Uint8Array,
    readonly entries: Map<number, XrefEntry>,
    /** Offsets in `entries` are relative to this position (the header). */
    readonly base: number,
    readonly limits: Limits,
    scan?: ScanResult,
  ) {
    this.caps = capsOf(limits);
    this.cache = new SizedLru(Math.floor(limits.objectCacheBytes * 0.75));
    this.stmCache = new SizedLru(Math.floor(limits.objectCacheBytes * 0.25));
    this.scanMemo = scan;
  }

  setHandler(handler: SecurityHandler | undefined, encryptNum: number | undefined): void {
    this.handler = handler;
    this.encryptNum = encryptNum;
    this.cache.clear();
    this.stmCache.clear();
  }

  private scan(): ScanResult {
    this.scanMemo ??= scanObjects(this.file, this.limits.maxObjects);
    return this.scanMemo;
  }

  /** The object with this number as the file stores it, or undefined when missing or free. */
  async load(num: number): Promise<PdfObject | undefined> {
    const hit = this.cache.get(num);
    if (hit) return hit.obj;
    const e = this.entries.get(num);
    if (!e || e.t === 0) return undefined;
    const r = e.t === 1 ? await this.loadTop(num, e) : await this.loadCompressed(num, e);
    this.cache.set(num, { obj: r.obj }, r.size);
    return r.obj;
  }

  /** Follows references (chains of them) as the file stores them. */
  async resolve(o: PdfObject | undefined): Promise<PdfObject | undefined> {
    for (let i = 0; i < 32 && o instanceof PdfRef; i++) o = await this.load(o.num);
    return o instanceof PdfRef ? undefined : o;
  }

  gen(num: number): number {
    const e = this.entries.get(num);
    return e && e.t !== 2 ? e.gen : 0;
  }

  maxNum(): number {
    let m = 0;
    for (const n of this.entries.keys()) if (n > m) m = n;
    return m;
  }

  private async loadTop(
    num: number,
    e: Extract<XrefEntry, { t: 1 }>,
  ): Promise<{ obj: PdfObject | undefined; size: number }> {
    const depth = this.limits.maxObjectDepth;
    let raw: RawObject | undefined = readIndirect(this.file, e.off + this.base, depth, this.caps);
    if (!raw || raw.num !== num) {
      this.repairs.offsets.add(num);
      // The offset is wrong: look the object up by scanning the file (once).
      const alt = this.scan().objs.get(num);
      raw = alt ? readIndirect(this.file, alt.off, depth, this.caps) : undefined;
      if (!alt || !raw || raw.num !== num) return { obj: undefined, size: 64 };
      e.off = alt.off - this.base;
    }
    if (raw.damaged) this.repairs.damaged.add(num);
    if (raw.gen !== e.gen) e.gen = raw.gen; // the key of encrypted data uses the generation stored with the object
    const ref = PdfRef.of(num, raw.gen);
    const decrypt = this.handler !== undefined && num !== this.encryptNum;
    let value = raw.value;
    if (raw.dataStart !== undefined && value instanceof PdfDict)
      return { obj: await this.buildStream(ref, value, raw.dataStart, decrypt), size: raw.extent * 2 + 256 };
    if (decrypt) value = await this.decryptValue(ref, value);
    return { obj: value, size: raw.extent * 2 + 96 };
  }

  private decryptValue(ref: PdfRef, value: PdfObject): Promise<PdfObject> {
    const h = this.handler!;
    return mapStrings(value, (s) => h.decryptString(ref, s.bytes), this.limits.maxObjectDepth);
  }

  private async buildStream(ref: PdfRef, dict0: PdfDict, dataStart: number, decrypt: boolean): Promise<PdfStream> {
    this.building.add(ref.num);
    try {
      let dict = dict0;
      for (const k of ['Filter', 'DecodeParms']) {
        const v = dict.get(k);
        if (v !== undefined) dict.set(k, await this.direct(v, 3));
      }
      let declared = dict.get('Length');
      if (declared instanceof PdfRef) declared = await this.lengthOf(declared, ref.num);
      let len: number;
      if (typeof declared === 'number' && checkLength(this.file, dataStart, declared)) len = declared;
      else {
        len = findStreamEnd(this.file, dataStart);
        this.repairs.lengths.add(ref.num);
      }
      dict.set('Length', len);
      // Cross-reference streams are never encrypted (§7.5.8.2).
      const crypt = decrypt && dict.name('Type') !== 'XRef';
      if (crypt) dict = (await this.decryptValue(ref, dict)) as PdfDict;
      const file = this.file;
      const encoded = async () => {
        const data = file.subarray(dataStart, dataStart + len);
        return crypt && this.handler ? this.handler.decryptStream(ref, data, dict) : data;
      };
      return new PdfStream(dict, encoded);
    } finally {
      this.building.delete(ref.num);
    }
  }

  /** Resolves references inside `o` for `levels` levels of arrays and dictionaries: /Filter and /DecodeParms are read directly. */
  private async direct(o: PdfObject, levels: number): Promise<PdfObject> {
    if (o instanceof PdfRef) {
      if (this.building.has(o.num)) return null;
      const v = await this.load(o.num);
      // A stream stays a reference: /DecodeParms names one (/JBIG2Globals).
      if (v instanceof PdfStream) return o;
      o = v ?? null;
    }
    if (levels <= 0) return o;
    if (Array.isArray(o)) {
      const out: PdfObject[] = [];
      for (const v of o) out.push(await this.direct(v, levels - 1));
      return out;
    }
    if (o instanceof PdfDict) {
      const out = new PdfDict();
      for (const [k, v] of o.entries()) out.set(k, await this.direct(v, levels - 1));
      return out;
    }
    return o;
  }

  /** An indirect /Length. Never follows chains that could loop: a length that is itself a stream is ignored. */
  private async lengthOf(r: PdfRef, streamNum: number): Promise<PdfObject | undefined> {
    if (this.building.has(r.num)) return undefined;
    const e = this.entries.get(r.num);
    if (!e) return undefined;
    if (e.t === 1) {
      const raw = readIndirect(this.file, e.off + this.base, 8, this.caps);
      return raw && raw.num === r.num && typeof raw.value === 'number' ? raw.value : undefined;
    }
    if (e.t === 2 && e.stm !== streamNum && !this.building.has(e.stm)) {
      const v = await this.load(r.num);
      return typeof v === 'number' ? v : undefined;
    }
    return undefined;
  }

  private async loadCompressed(
    num: number,
    e: Extract<XrefEntry, { t: 2 }>,
  ): Promise<{ obj: PdfObject | undefined; size: number }> {
    const os = await this.getObjStm(e.stm);
    const off = os?.index.get(num);
    if (!os || off === undefined) return { obj: undefined, size: 64 };
    const lex = new Lexer(os.data, os.first + off);
    let v: PdfObject | Keyword;
    try {
      v = parseObject(lex, { refs: true, maxDepth: this.limits.maxObjectDepth, ...this.caps });
    } catch (err) {
      if (!(err instanceof DamagedObject)) throw err;
      this.repairs.damaged.add(num);
      return { obj: undefined, size: 64 };
    }
    if (v instanceof Keyword) return { obj: undefined, size: 64 };
    return { obj: v, size: lex.pos - os.first - off + 96 };
  }

  private async getObjStm(stmNum: number): Promise<ObjStm | undefined> {
    const hit = this.stmCache.get(stmNum);
    if (hit) return hit;
    const e = this.entries.get(stmNum);
    if (!e || e.t !== 1) return undefined; // an object stream cannot live in another object stream
    const s = await this.load(stmNum);
    if (!(s instanceof PdfStream)) return undefined;
    const data = decodeStream(s.dict, await s.encoded(), {
      maxDecodedBytes: this.limits.maxDecodedBytes,
      maxDecodeRatio: this.limits.maxDecodeRatio,
    });
    const n = await this.resolve(s.dict.get('N'));
    const first = await this.resolve(s.dict.get('First'));
    if (typeof n !== 'number' || typeof first !== 'number' || n < 0 || first < 0 || first > data.length)
      throw new PdfSlimError('damaged', 'Bad object stream header.');
    const count = Math.min(Math.floor(n), Math.floor(first / 2), this.limits.maxObjects);
    const lex = new Lexer(data, 0, first);
    const index = new Map<number, number>();
    const nums: number[] = [];
    for (let i = 0; i < count; i++) {
      const a = lex.next();
      const b = lex.next();
      if (a.t !== 'num' || b.t !== 'num') break;
      nums.push(a.v);
      if (!index.has(a.v)) index.set(a.v, b.v);
    }
    const os: ObjStm = { data, first, index, nums };
    this.stmCache.set(stmNum, os, data.length + nums.length * 40 + 64);
    return os;
  }

  /** After recovery: makes the members of the object streams that were found loadable (later definitions win). */
  async expandObjStms(list: { num: number; off: number }[]): Promise<void> {
    for (const { num, off } of [...list].sort((a, b) => a.off - b.off)) {
      let os: ObjStm | undefined;
      try {
        os = await this.getObjStm(num);
      } catch (e) {
        if (isLimit(e)) throw e;
      }
      if (!os) continue;
      os.nums.forEach((n, idx) => {
        if (n === num) return;
        const cur = this.entries.get(n);
        if (cur && cur.t === 1 && cur.off > off) return; // the plain object is newer
        this.entries.set(n, { t: 2, stm: num, idx });
      });
    }
  }
}

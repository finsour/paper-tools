// ISO 32000-2:2020 §7.3 (objects). The object model: parsing is in lexer.ts and parser.ts, writing in serialize.ts and
// writer/, decoding in filters/.
import { PdfSlimError } from '../errors.js';

export type PdfArray = PdfObject[];
export type PdfObject = null | boolean | number | PdfName | PdfString | PdfRef | PdfArray | PdfDict | PdfStream;

/** A name object (§7.3.5), stored without the leading slash and with #xx escapes already decoded. */
export class PdfName {
  private static readonly cache = new Map<string, PdfName>();
  private constructor(readonly name: string) {}
  /** Common names are shared; the cache is bounded so hostile files cannot grow it without limit. */
  static of(name: string): PdfName {
    const hit = PdfName.cache.get(name);
    if (hit) return hit;
    const n = new PdfName(name);
    if (PdfName.cache.size < 4096) PdfName.cache.set(name, n);
    return n;
  }
}

/** An indirect reference (§7.3.10). */
export class PdfRef {
  private constructor(
    readonly num: number,
    readonly gen: number,
  ) {}
  static of(num: number, gen = 0): PdfRef {
    if (!Number.isInteger(num) || num < 0 || !Number.isInteger(gen) || gen < 0 || gen > 65535)
      throw new PdfSlimError('damaged', `The file holds a bad object reference (${num} ${gen}).`);
    return new PdfRef(num, gen);
  }
}

/** A string object (§7.3.4): raw bytes, after decryption. `hex` records how it was written. */
export class PdfString {
  constructor(
    readonly bytes: Uint8Array,
    readonly hex = false,
  ) {}
}

/** A dictionary (§7.3.7). Keys are names without the slash. Setting undefined deletes. */
export class PdfDict {
  private readonly map: Map<string, PdfObject>;
  constructor(entries?: Iterable<readonly [string, PdfObject]> | Record<string, PdfObject>) {
    this.map = new Map(
      entries == null
        ? []
        : Symbol.iterator in entries
          ? (entries as Iterable<[string, PdfObject]>)
          : Object.entries(entries),
    );
  }
  get(key: string): PdfObject | undefined {
    return this.map.get(key);
  }
  set(key: string, value: PdfObject | undefined): this {
    if (value === undefined) this.map.delete(key);
    else this.map.set(key, value);
    return this;
  }
  delete(key: string): boolean {
    return this.map.delete(key);
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
  keys(): string[] {
    return [...this.map.keys()];
  }
  entries(): IterableIterator<[string, PdfObject]> {
    return this.map.entries();
  }
  values(): IterableIterator<PdfObject> {
    return this.map.values();
  }
  get size(): number {
    return this.map.size;
  }
  /** Shallow copy: nested arrays and dictionaries are shared. */
  clone(): PdfDict {
    return new PdfDict(this.map);
  }
  /** The value when it is a direct name (references are not followed). */
  name(key: string): string | undefined {
    const v = this.map.get(key);
    return v instanceof PdfName ? v.name : undefined;
  }
  /** The value when it is a direct number (references are not followed). */
  num(key: string): number | undefined {
    const v = this.map.get(key);
    return typeof v === 'number' ? v : undefined;
  }
}

/**
 * A stream (§7.3.8). `/Filter` and `/DecodeParms` in `dict` are direct objects (the loader resolves them). The writer sets
 * `/Length`.
 */
export class PdfStream {
  constructor(
    readonly dict: PdfDict,
    /** The filtered (still encoded) bytes, after decryption. */
    readonly encoded: () => Promise<Uint8Array>,
  ) {}
  /** A stream over bytes that are already encoded as `dict` says. */
  static of(dict: PdfDict, data: Uint8Array): PdfStream {
    const d = dict.clone();
    d.set('Length', data.length);
    return new PdfStream(d, async () => data);
  }
}

/** The dictionary of a dictionary or a stream. */
export const dictOf = (o: unknown): PdfDict | undefined =>
  o instanceof PdfDict ? o : o instanceof PdfStream ? o.dict : undefined;

/** A value as a list: nothing, one object, or the array itself. */
export const asList = (v: PdfObject | undefined): PdfObject[] => (v == null ? [] : Array.isArray(v) ? v : [v]);

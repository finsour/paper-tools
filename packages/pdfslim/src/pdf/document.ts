// ISO 32000-2:2020 §7.5 (file structure) and §7.7.2 (catalog). Opens a file: header, cross-reference sections (rebuilt by
// scanning when they are wrong), encryption, catalog and page tree. Objects are loaded on demand.
import { isLimit, PdfSlimError } from '../errors.js';
import { DEFAULT_LIMITS, type Limits } from '../types.js';
import { openSecurityHandler, type SecurityHandler } from './crypt/index.js';
import { PdfRef, PdfStream, dictOf, type PdfDict, type PdfObject } from './objects.js';
import { indexOfAscii } from './objectio.js';
import { Store } from './loader.js';
import { walkPages, type Page } from './pages.js';
import { recoverXref, type Recovered } from './recover.js';
import { detectBase, findStartXref, readXrefChain } from './xref.js';

export interface TrailerEntries {
  Root: PdfRef;
  Info?: PdfObject;
  ID?: PdfObject;
  Encrypt?: PdfObject;
}

export interface OpenOptions {
  password?: string;
  limits?: Partial<Limits>;
}

interface Setup {
  store: Store;
  trailer: TrailerEntries;
  catalog: PdfDict;
  pages: Page[];
  /** Page tree entries that could not be read. */
  skipped: number;
  recovered: boolean;
  version: string;
}

/** A password problem or a limit is final: rebuilding the file would not change it. */
const isFinal = (e: unknown): boolean =>
  isLimit(e) || (e instanceof PdfSlimError && ['password-required', 'wrong-password'].includes(e.code));

const versionNumber = (v: string): number => {
  const m = /^(\d+)\.(\d+)/.exec(v);
  return m ? Number(m[1]) * 100 + Number(m[2]) : 0;
};

async function setup(
  file: Uint8Array,
  password: string | undefined,
  limits: Limits,
  header: { pos: number; version: string },
  recover: boolean,
): Promise<Setup> {
  let store: Store;
  let raw: PdfDict;
  let rec: Recovered | undefined;
  if (!recover) {
    const start = findStartXref(file);
    const base = start === undefined ? undefined : detectBase(file, start, header.pos);
    if (start === undefined || base === undefined)
      throw new PdfSlimError('damaged', 'The file has no readable cross-reference section.');
    const xref = readXrefChain(file, start, base, limits);
    store = new Store(file, xref.entries, base, limits);
    raw = xref.trailer;
  } else {
    rec = recoverXref(file, limits);
    store = new Store(file, rec.entries, 0, limits, rec.scan);
    raw = rec.trailer;
  }

  // Encryption (§7.6): the /Encrypt dictionary itself is not encrypted.
  const encrypt = raw.get('Encrypt') ?? undefined;
  const id = await store.resolve(raw.get('ID'));
  if (encrypt !== undefined) {
    const dict = dictOf(await store.resolve(encrypt));
    if (!dict) throw new PdfSlimError('damaged', 'The /Encrypt entry is not a dictionary.');
    const handler = await openSecurityHandler(dict, Array.isArray(id) ? id : undefined, password);
    store.setHandler(handler, encrypt instanceof PdfRef ? encrypt.num : undefined);
  }
  if (rec) await store.expandObjStms(rec.objStms);

  let root = raw.get('Root');
  let catalog = root instanceof PdfRef ? dictOf(await store.resolve(root)) : undefined;
  if (!catalog?.has('Pages') && rec) {
    for (const c of rec.catalogs) {
      const d = dictOf(await store.resolve(c));
      if (d) {
        root = c;
        catalog = d;
        break;
      }
    }
  }
  if (!(root instanceof PdfRef) || !catalog) throw new PdfSlimError('damaged', 'The document catalog is missing.');
  const { pages, skipped } = await walkPages(catalog.get('Pages'), (o) => store.resolve(o), limits);

  const trailer: TrailerEntries = { Root: root };
  const info = raw.get('Info');
  if (info !== undefined && info !== null) trailer.Info = info;
  if (Array.isArray(id)) trailer.ID = id;
  if (encrypt !== undefined) trailer.Encrypt = encrypt;
  const declared = catalog.name('Version');
  const version = declared && versionNumber(declared) > versionNumber(header.version) ? declared : header.version;
  return { store, trailer, catalog, pages, skipped, recovered: recover, version };
}

export class PdfDocument {
  private constructor(
    private readonly s: Setup,
    readonly limits: Limits,
  ) {}

  /**
   * Opens a document, repairing it when needed. Throws PdfSlimError: 'not-a-pdf', 'password-required', 'wrong-password',
   * 'unsupported', 'damaged' or 'limit'.
   */
  static async open(file: Uint8Array, options: OpenOptions = {}): Promise<PdfDocument> {
    const limits: Limits = { ...DEFAULT_LIMITS, ...options.limits };
    if (file.length > limits.maxFileBytes) throw new PdfSlimError('limit', 'The file is larger than maxFileBytes.');
    const pos = indexOfAscii(file.subarray(0, 1024), '%PDF-');
    if (pos < 0) throw new PdfSlimError('not-a-pdf', 'This is not a PDF file.');
    const m = /^\d\.\d+/.exec(String.fromCharCode(...file.subarray(pos + 5, pos + 12)));
    const header = { pos, version: m ? m[0] : '1.4' };

    let first: Setup | undefined;
    let failure: unknown;
    for (const recover of [false, true]) {
      try {
        const s = await setup(file, options.password, limits, header, recover);
        if (s.pages.length > 0) return new PdfDocument(s, limits);
        first ??= s;
      } catch (e) {
        if (isFinal(e)) throw e;
        failure = e;
      }
    }
    if (first) throw new PdfSlimError('damaged', 'No page of this file could be read.');
    throw failure instanceof PdfSlimError ? failure : new PdfSlimError('damaged', 'This file could not be read.');
  }

  /** The header version, or the catalog's /Version when that is higher. */
  get version(): string {
    return this.s.version;
  }
  get handler(): SecurityHandler | undefined {
    return this.s.store.handler;
  }
  get encryptNum(): number | undefined {
    return this.s.store.encryptNum;
  }
  get trailer(): TrailerEntries {
    return this.s.trailer;
  }
  get catalog(): PdfDict {
    return this.s.catalog;
  }
  get pages(): readonly Page[] {
    return this.s.pages;
  }
  /** True when something had to be repaired so far (objects are read on demand). */
  get repaired(): boolean {
    const r = this.s.store.repairs;
    return this.s.recovered || this.s.skipped > 0 || r.offsets.size + r.lengths.size + r.damaged.size > 0;
  }
  /** The highest object number the file uses. */
  get maxObjectNumber(): number {
    return this.s.store.maxNum();
  }

  /** The object with this number, or undefined when it is missing or free. */
  get(num: number): Promise<PdfObject | undefined> {
    return this.s.store.load(num);
  }
  /** Follows references, and chains of them. A missing object is undefined (a null reference, §7.3.10). */
  async resolve(o: PdfObject | undefined): Promise<PdfObject | undefined> {
    return this.s.store.resolve(o);
  }
  /** The resolved value's dictionary (of a dictionary or a stream). */
  async dict(o: PdfObject | undefined): Promise<PdfDict | undefined> {
    return dictOf(await this.resolve(o));
  }
  async stream(o: PdfObject | undefined): Promise<PdfStream | undefined> {
    const v = await this.resolve(o);
    return v instanceof PdfStream ? v : undefined;
  }
}

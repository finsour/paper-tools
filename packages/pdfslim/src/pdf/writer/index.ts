// ISO 32000-2:2020 §7.5.4 to §7.5.8 (cross-reference tables and streams, trailer, object streams). Writes the objects
// reachable from the trailer as one new compact file: duplicates merged, streams recompressed, objects renumbered. An
// encrypted file stays encrypted with the same key.
import { PdfSlimError } from '../../errors.js';
import type { ChangeSet } from '../changes.js';
import type { PdfDocument, TrailerEntries } from '../document.js';
import { encodeFlate } from '../filters/index.js';
import { PdfDict, PdfName, PdfRef, PdfStream, PdfString, type PdfObject } from '../objects.js';
import { collectRefs } from '../refs.js';
import { writeObject } from '../serialize.js';
import { findDuplicates, signatureRelated } from './dedupe.js';
import { emitIndirect, type EmitEnv } from './emit.js';
import { buildObjStm, encodeXrefStream, type XrefEntry } from './objstm.js';
import { Output } from './output.js';
import { recompressStream, type RecompressMode, type Recompressed } from './recompress.js';

const OBJECTS_PER_STREAM = 100;

/** Recompression results of unchanged streams, kept between several writes of one document. */
export type RecompressCache = Map<string, Recompressed | null>;

export interface WriteOptions {
  /** Object streams and a cross-reference stream (PDF 1.5). PDF/A-1 does not allow them. */
  objectStreams: boolean;
  recompress: RecompressMode;
  /** The header version is raised to this when it is lower. */
  minVersion: string;
  cache: RecompressCache;
  /** Called between objects; rejects to cancel. */
  pause: () => Promise<void>;
  onProgress: (fraction: number) => void;
}

/** Stream objects of the source file's own structure: the new file has its own. */
const isStructure = (o: PdfObject): boolean =>
  o instanceof PdfStream && (o.dict.name('Type') === 'XRef' || o.dict.name('Type') === 'ObjStm');

/** What an object points at. A stream's /Length is written anew, so it is not followed. */
function refsOf(o: PdfObject): PdfObject {
  if (!(o instanceof PdfStream)) return o;
  if (!(o.dict.get('Length') instanceof PdfRef)) return o.dict;
  return o.dict.clone().set('Length', undefined);
}

export async function writeDocument(doc: PdfDocument, changes: ChangeSet, options: WriteOptions): Promise<Uint8Array> {
  const { objectStreams, pause } = options;
  const { trailer } = doc;
  const { maxObjectDepth: maxDepth, maxObjects } = doc.limits;
  const roots = [trailer.Root, trailer.Info, trailer.Encrypt].filter((v) => v !== undefined);

  // 1. Reachable objects, in the order they are found.
  const objects = new Map<number, PdfObject>();
  const queue: number[] = [];
  const queued = new Set<number>();
  const enqueue = (r: PdfRef) => {
    if (r.num > maxObjects + changes.objects.size) throw new PdfSlimError('limit', 'Too many objects.');
    if (r.num > 0 && !queued.has(r.num)) {
      queued.add(r.num);
      queue.push(r.num);
    }
  };
  for (const v of roots) collectRefs(v, enqueue, maxDepth);
  for (let i = 0; i < queue.length; i++) {
    await pause();
    const obj = changes.objects.get(queue[i]) ?? (await doc.get(queue[i]));
    if (obj === undefined || isStructure(obj)) continue; // a dangling reference becomes null
    objects.set(queue[i], obj);
    collectRefs(refsOf(obj), enqueue, maxDepth);
  }
  options.onProgress(0.3);

  // 2. Duplicates.
  const pinned = signatureRelated({ objs: objects }, trailer.Root);
  for (const v of roots) if (v instanceof PdfRef) pinned.add(v.num);
  const duplicates = await findDuplicates({
    nums: [...objects.keys()],
    objs: objects,
    pinned,
    maxDepth,
    pause,
  });
  const kept = (n: number) => duplicates.get(n) ?? n;
  options.onProgress(0.5);

  // 3. Final order (walked again over the merged graph) and new numbers from 1.
  const order: number[] = [];
  const numbers = new Map<number, number>();
  const add = (r: PdfRef) => {
    const n = kept(r.num);
    if (objects.has(n) && !numbers.has(n)) {
      order.push(n);
      numbers.set(n, order.length);
    }
  };
  for (const v of roots) collectRefs(v, add, maxDepth);
  for (let i = 0; i < order.length; i++) collectRefs(refsOf(objects.get(order[i])!), add, maxDepth);

  const renumber = (o: PdfObject, depth = 0): PdfObject => {
    if (depth > maxDepth) throw new PdfSlimError('limit', 'Objects are nested too deeply.');
    if (o instanceof PdfRef) {
      const to = numbers.get(kept(o.num));
      return to === undefined ? null : PdfRef.of(to);
    }
    if (Array.isArray(o)) return o.map((v) => renumber(v, depth + 1));
    if (o instanceof PdfDict) {
      const d = new PdfDict();
      for (const [k, v] of o.entries()) d.set(k, renumber(v, depth + 1));
      return d;
    }
    return o;
  };

  // 4. Top-level objects, then the object streams, then the cross-reference section.
  const encryptNum = trailer.Encrypt instanceof PdfRef ? numbers.get(trailer.Encrypt.num) : undefined;
  const env: EmitEnv = { handler: doc.handler, encryptNum, maxDepth };
  const packed = objectStreams
    ? order.filter((n) => !(objects.get(n) instanceof PdfStream) && numbers.get(n) !== encryptNum)
    : [];
  const isPacked = new Set(packed);
  const streamCount = Math.ceil(packed.length / OBJECTS_PER_STREAM);
  const xrefNum = order.length + streamCount + 1;

  const version = objectStreams && parseFloat(options.minVersion) < 1.5 ? '1.5' : options.minVersion;
  const out = new Output();
  out.w.ascii(`%PDF-${version}\n`).bytes(Uint8Array.of(0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a));
  const entries: XrefEntry[] = [{ num: 0, type: 0, a: 0, b: 65535 }];

  for (let i = 0; i < order.length; i++) {
    const n = order[i];
    if (isPacked.has(n)) continue;
    await pause();
    const obj = objects.get(n)!;
    const num = numbers.get(n)!;
    entries.push({ num, type: 1, a: out.position, b: 0 });
    if (obj instanceof PdfStream) {
      const small = await recompressed(n, obj, changes.objects.has(n), doc, options);
      const dict = renumber(small ? small.dict : obj.dict) as PdfDict;
      const data = small?.data;
      await emitIndirect(out, num, 0, new PdfStream(dict, data ? async () => data : obj.encoded), env);
    } else await emitIndirect(out, num, 0, renumber(obj), env);
    options.onProgress(0.5 + (0.5 * i) / order.length);
  }

  for (let s = 0; s < streamCount; s++) {
    await pause();
    const items = packed
      .slice(s * OBJECTS_PER_STREAM, (s + 1) * OBJECTS_PER_STREAM)
      .map((n) => ({ num: numbers.get(n)!, obj: renumber(objects.get(n)!) }));
    const { dict, data } = buildObjStm(items);
    dict.set('Filter', PdfName.of('FlateDecode'));
    const small = encodeFlate(data, options.recompress === 'max' ? 9 : 6);
    const num = order.length + 1 + s;
    entries.push({ num, type: 1, a: out.position, b: 0 });
    items.forEach((it, index) => entries.push({ num: it.num, type: 2, a: num, b: index }));
    await emitIndirect(out, num, 0, PdfStream.of(dict, small), env);
  }

  const newTrailer = (size: number) => trailerDict(trailer, size, renumber, doc.handler !== undefined, out);
  if (objectStreams) {
    const at = out.position;
    entries.push({ num: xrefNum, type: 1, a: at, b: 0 });
    entries.sort((a, b) => a.num - b.num);
    const xref = encodeXrefStream(entries);
    const d = newTrailer(xrefNum + 1);
    d.set('Type', PdfName.of('XRef'));
    d.set('W', xref.w);
    d.set('Index', xref.index);
    d.set('Filter', PdfName.of('FlateDecode'));
    d.set('DecodeParms', xref.parms);
    await emitIndirect(out, xrefNum, 0, PdfStream.of(d, xref.data), env);
    out.w.ascii(`startxref\n${at}\n%%EOF\n`);
  } else {
    // Numbers are 1..n without gaps, so the table is one subsection.
    entries.sort((a, b) => a.num - b.num);
    const at = out.position;
    out.w.ascii(`xref\n0 ${entries.length}\n`);
    for (const e of entries) {
      const offset = String(e.type === 1 ? e.a : 0).padStart(10, '0');
      out.w.ascii(`${offset} ${String(e.b).padStart(5, '0')} ${e.type === 1 ? 'n' : 'f'} \n`);
    }
    out.w.ascii('trailer\n');
    writeObject(out.w, newTrailer(entries.length));
    out.w.ascii(`\nstartxref\n${at}\n%%EOF\n`);
  }
  options.onProgress(1);
  return out.join();
}

async function recompressed(
  num: number,
  stream: PdfStream,
  changed: boolean,
  doc: PdfDocument,
  options: WriteOptions,
): Promise<Recompressed | undefined> {
  if (changed) return undefined; // the caller encoded it already
  const key = `${options.recompress} ${num}`;
  const hit = options.cache.get(key);
  if (hit !== undefined) return hit ?? undefined;
  const result = await recompressStream(stream, options.recompress, doc.limits);
  options.cache.set(key, result ?? null);
  return result;
}

/** The trailer with new references. The first file identifier is kept (encryption keys depend on it, §7.6.4). */
function trailerDict(
  t: TrailerEntries,
  size: number,
  renumber: (o: PdfObject) => PdfObject,
  encrypted: boolean,
  out: Output,
): PdfDict {
  const d = new PdfDict();
  d.set('Size', size);
  d.set('Root', renumber(t.Root));
  if (t.Info !== undefined) d.set('Info', renumber(t.Info));
  if (t.Encrypt !== undefined) d.set('Encrypt', renumber(t.Encrypt));
  const old = Array.isArray(t.ID) && t.ID[0] instanceof PdfString ? t.ID[0] : undefined;
  // Without an identifier an encrypted file was keyed with an empty one: adding one would change the key.
  if (old || !encrypted) {
    // Taken from the content (ISO 32000-2 §14.4), not random: the same input gives the same bytes.
    const second = new PdfString(out.digest(), true);
    d.set('ID', [old ?? second, second]);
  }
  return d;
}

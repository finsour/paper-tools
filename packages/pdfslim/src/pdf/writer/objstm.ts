// ISO 32000-2:2020 §7.5.7 (object streams: /Type /ObjStm, /N, /First, then N pairs "number offset" and
// the objects without "obj"/"endobj"), §7.5.8 (cross-reference streams: /W, /Index, entry types 0, 1 and 2).
import { encodeFlate } from '../filters/index.js';
import { PdfDict, PdfName, type PdfObject } from '../objects.js';
import { ByteWriter, writeObject } from '../serialize.js';

/** The uncompressed data and dictionary (without /Filter and /Length) of one object stream. Strings are NOT encrypted here: §7.6 encrypts the stream as a whole. */
export function buildObjStm(items: { num: number; obj: PdfObject }[]): { dict: PdfDict; data: Uint8Array } {
  const body = new ByteWriter(4096);
  const offs: number[] = [];
  for (const it of items) {
    offs.push(body.length);
    writeObject(body, it.obj);
    body.byte(0x0a);
  }
  const head = new ByteWriter(items.length * 12 + body.length);
  items.forEach((it, i) => head.ascii(`${it.num} ${offs[i]}\n`));
  const first = head.length;
  head.bytes(body.toBytes());
  const dict = new PdfDict();
  dict.set('Type', PdfName.of('ObjStm'));
  dict.set('N', items.length);
  dict.set('First', first);
  return { dict, data: head.toBytes() };
}

export interface XrefEntry {
  num: number;
  /** 0 free, 1 at a byte offset, 2 inside an object stream. */
  type: 0 | 1 | 2;
  /** Offset (type 1), object stream number (type 2), next free (type 0). */
  a: number;
  /** Generation (types 0 and 1) or index inside the object stream (type 2). */
  b: number;
}

const width = (max: number) => {
  let w = 1;
  while (max >= 256 ** w) w++;
  return w;
};

/** Cross-reference stream data for entries sorted by number (Flate with the PNG Up predictor) and the entries /W, /Index, /DecodeParms. */
export function encodeXrefStream(ents: XrefEntry[]): {
  data: Uint8Array;
  w: number[];
  index: number[];
  parms: PdfDict;
} {
  const w2 = width(ents.reduce((m, e) => Math.max(m, e.type === 0 ? 0 : e.a), 0));
  const w3 = width(ents.reduce((m, e) => Math.max(m, e.b), 0));
  const row = 1 + w2 + w3;
  // Each row starts with the PNG filter type 2 (Up): the difference to the row above, which is mostly constant.
  const out = new Uint8Array(ents.length * (row + 1));
  const prev = new Uint8Array(row);
  const cur = new Uint8Array(row);
  const index: number[] = [];
  let p = 0;
  ents.forEach((e, i) => {
    cur[0] = e.type;
    for (let k = 0; k < w2; k++) cur[1 + k] = Math.floor(e.a / 256 ** (w2 - 1 - k)) & 0xff;
    for (let k = 0; k < w3; k++) cur[1 + w2 + k] = Math.floor(e.b / 256 ** (w3 - 1 - k)) & 0xff;
    out[p++] = 2;
    for (let k = 0; k < row; k++) out[p++] = (cur[k] - prev[k]) & 0xff;
    prev.set(cur);
    if (i > 0 && ents[i - 1].num + 1 === e.num) index[index.length - 1]++;
    else index.push(e.num, 1);
  });
  return { data: encodeFlate(out, 9), w: [1, w2, w3], index, parms: new PdfDict({ Predictor: 12, Columns: row }) };
}

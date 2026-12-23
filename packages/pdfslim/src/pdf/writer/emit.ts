// ISO 32000-2:2020 §7.3.8 (streams), §7.3.10 (indirect objects) and §7.6 (strings and stream data are encrypted per
// object). Writes one indirect object, encrypted with the file's own key when the file is encrypted.
import type { SecurityHandler } from '../crypt/index.js';
import { PdfRef, PdfStream, type PdfDict, type PdfObject } from '../objects.js';
import { mapStrings } from '../refs.js';
import { writeObject } from '../serialize.js';
import type { Output } from './output.js';

export interface EmitEnv {
  handler: SecurityHandler | undefined;
  /** The /Encrypt dictionary object is never encrypted. */
  encryptNum: number | undefined;
  maxDepth: number;
}

export async function emitIndirect(out: Output, num: number, gen: number, obj: PdfObject, env: EmitEnv): Promise<void> {
  const ref = PdfRef.of(num, gen);
  const handler = num === env.encryptNum ? undefined : env.handler;
  const encryptStrings = async (o: PdfObject): Promise<PdfObject> =>
    handler ? mapStrings(o, (s) => handler.encryptString(ref, s.bytes), env.maxDepth) : o;

  out.w.ascii(`${num} ${gen} obj\n`);
  if (obj instanceof PdfStream) {
    let dict = obj.dict.clone();
    let data = await obj.encoded();
    // Cross-reference streams are never encrypted (§7.5.8.2).
    if (handler && dict.name('Type') !== 'XRef') {
      data = await handler.encryptStream(ref, data, dict);
      dict = (await encryptStrings(dict)) as PdfDict;
    }
    dict.set('Length', data.length);
    writeObject(out.w, dict);
    out.w.ascii('\nstream\n');
    out.data(data);
    out.w.ascii('\nendstream');
  } else writeObject(out.w, await encryptStrings(obj));
  out.w.ascii('\nendobj\n');
}

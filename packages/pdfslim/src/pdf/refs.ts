// ISO 32000-2:2020 §7.6.2 (strings and streams are encrypted, with the exceptions below), §12.8.1
// (the /Contents of a signature dictionary is not encrypted). Maps the strings inside one object, for decryption on load and
// encryption on save.
import { PdfSlimError } from '../errors.js';
import { PdfDict, PdfRef, PdfString, type PdfObject } from './objects.js';

/** A signature dictionary: its /Contents holds the signature bytes, which are never encrypted. */
export function isSigDict(d: PdfDict): boolean {
  const t = d.name('Type');
  return d.has('ByteRange') || t === 'Sig' || t === 'DocTimeStamp';
}

function hasStrings(o: PdfObject, depth: number): boolean {
  if (o instanceof PdfString) return true;
  if (depth > 256) return false;
  if (Array.isArray(o)) return o.some((v) => hasStrings(v, depth + 1));
  if (o instanceof PdfDict) {
    for (const [, v] of o.entries()) if (hasStrings(v, depth + 1)) return true;
  }
  return false;
}

/** A copy of `obj` with every string replaced by fn(string); the original is not modified. Streams are not entered. */
export async function mapStrings(
  obj: PdfObject,
  fn: (s: PdfString) => Promise<Uint8Array>,
  maxDepth = 256,
): Promise<PdfObject> {
  if (!hasStrings(obj, 0)) return obj;
  const walk = async (o: PdfObject, depth: number): Promise<PdfObject> => {
    if (depth > maxDepth) throw new PdfSlimError('limit', 'Objects are nested too deeply.');
    if (o instanceof PdfString) return new PdfString(await fn(o), o.hex);
    if (Array.isArray(o)) {
      const out: PdfObject[] = [];
      for (const v of o) out.push(await walk(v, depth + 1));
      return out;
    }
    if (o instanceof PdfDict) {
      const sig = isSigDict(o);
      const out = new PdfDict();
      for (const [k, v] of o.entries()) out.set(k, sig && k === 'Contents' ? v : await walk(v, depth + 1));
      return out;
    }
    return o;
  };
  return walk(obj, 0);
}

/** Calls `visit` for every reference inside `obj` (not entering streams' data). */
export function collectRefs(obj: PdfObject, visit: (r: PdfRef) => void, maxDepth = 256): void {
  const stack: [PdfObject, number][] = [[obj, 0]];
  while (stack.length) {
    const [o, d] = stack.pop()!;
    if (o instanceof PdfRef) visit(o);
    else if (d > maxDepth) throw new PdfSlimError('limit', 'Objects are nested too deeply.');
    else if (Array.isArray(o)) for (const v of o) stack.push([v, d + 1]);
    else if (o instanceof PdfDict) for (const [, v] of o.entries()) stack.push([v, d + 1]);
  }
}

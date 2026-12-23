// Merges indirect objects with identical content. Two objects are equal when their serialization is the same after every
// reference is replaced by the class of its target: computed as the coarsest stable partition (start from the local
// shape, split classes whose targets fall in different classes, until nothing splits), which also handles cycles.
import { PdfSlimError } from '../../errors.js';
import { PdfDict, PdfName, PdfRef, PdfStream, PdfString, type PdfObject } from '../objects.js';
import { collectRefs } from '../refs.js';

/** /Type values whose identity matters: merging two of them would change the document's structure or meaning. */
const KEEP_TYPES = new Set([
  'Catalog', 'Pages', 'Page', 'Annot', 'Sig', 'DocTimeStamp', 'OCG', 'OCMD', 'StructElem', 'StructTreeRoot', 'Outlines', 'Encrypt', 'ObjStm', 'XRef', 'Names', 'Template',
]); // prettier-ignore
/** Keys that link an object into a structure (tree, list, form hierarchy, annotation to page). */
const LINK_KEYS = ['Parent', 'P', 'Kids', 'Prev', 'Next', 'First', 'Last', 'FT', 'T', 'Popup', 'IRT', 'ByteRange'];

/** False for objects that must stay separate even when a copy exists. */
function isMergeable(obj: PdfObject): boolean {
  const d = obj instanceof PdfStream ? obj.dict : obj instanceof PdfDict ? obj : undefined;
  if (!d) return Array.isArray(obj); // arrays (rects, widths) merge; numbers, names and strings as objects are left alone
  const t = d.name('Type');
  if (t !== undefined && KEEP_TYPES.has(t)) return false;
  if (LINK_KEYS.some((k) => d.has(k))) return false;
  if (d.has('Rect') && d.has('Subtype')) return false; // an annotation without /Type
  return true;
}

export interface DedupeInput {
  /** Reachable objects in discovery order. */
  nums: number[];
  objs: Map<number, PdfObject>;
  /** Never merged and never removed (catalog, /Info, /Encrypt, and what /Perms and /DSS reach). */
  pinned: Set<number>;
  maxDepth: number;
  /** Called now and then; rejects to cancel. */
  pause(): Promise<void>;
}

class Hash64 {
  private a = 0x811c9dc5;
  private b = 0x9747b28c;
  private len = 0;
  update(d: Uint8Array): void {
    let a = this.a;
    let b = this.b;
    for (let i = 0; i < d.length; i++) {
      a = Math.imul(a ^ d[i], 0x01000193);
      b = Math.imul(b ^ d[i], 0x5bd1e995);
      b ^= b >>> 13;
    }
    this.a = a;
    this.b = b;
    this.len += d.length;
  }
  digest(): string {
    return `${(this.a >>> 0).toString(16)}.${(this.b >>> 0).toString(16)}.${this.len}`;
  }
}

/** Local shape: the serialization with references cut out (collected in order) and, for streams, without /Length. */
function shape(obj: PdfObject, refs: number[], maxDepth: number): string {
  const parts: string[] = [];
  const walk = (o: PdfObject, depth: number, skip?: string): void => {
    if (depth > maxDepth) throw new PdfSlimError('limit', 'Objects are nested too deeply.');
    if (o === null) parts.push('n');
    else if (typeof o === 'boolean') parts.push(o ? 't' : 'f');
    else if (typeof o === 'number') parts.push(`i${o};`);
    else if (o instanceof PdfName) parts.push(`N${o.name.length}:${o.name}`);
    else if (o instanceof PdfString) {
      let s = '';
      for (let i = 0; i < o.bytes.length; i += 4096) s += String.fromCharCode(...o.bytes.subarray(i, i + 4096));
      parts.push(`S${o.bytes.length}:${s}`);
    } else if (o instanceof PdfRef) {
      refs.push(o.num);
      parts.push('R');
    } else if (Array.isArray(o)) {
      parts.push('[');
      for (const v of o) walk(v, depth + 1);
      parts.push(']');
    } else if (o instanceof PdfDict) {
      parts.push('<');
      for (const k of o.keys().sort()) {
        if (k === skip) continue;
        parts.push(`K${k.length}:${k}`);
        walk(o.get(k)!, depth + 1);
      }
      parts.push('>');
    } else parts.push('?');
  };
  if (obj instanceof PdfStream) walk(obj.dict, 0, 'Length');
  else walk(obj, 0);
  return parts.join('');
}

const sameBytes = async (a: PdfStream, b: PdfStream): Promise<boolean> => {
  const x = await a.encoded();
  const y = await b.encoded();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

const MAX_ROUNDS = 1000;

/** Maps every dropped duplicate to the number of the object that replaces it (the first one in discovery order). */
export async function findDuplicates(inp: DedupeInput): Promise<Map<number, number>> {
  const n = inp.nums.length;
  const index = new Map<number, number>();
  inp.nums.forEach((num, i) => index.set(num, i));
  const shapes: string[] = new Array(n);
  const refsOf: number[][] = new Array(n);
  const mergeable: boolean[] = new Array(n);
  const streams: (PdfStream | undefined)[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const num = inp.nums[i];
    const obj = inp.objs.get(num)!;
    const refs: number[] = [];
    shapes[i] = shape(obj, refs, inp.maxDepth);
    refsOf[i] = refs.map((r) => index.get(r) ?? -1);
    mergeable[i] = !inp.pinned.has(num) && isMergeable(obj);
    if (obj instanceof PdfStream) {
      streams[i] = obj;
    }
    if ((i & 255) === 0) await inp.pause();
  }
  // Streams: hash the data only when another stream has the same dictionary shape.
  const seen = new Map<string, number[]>();
  streams.forEach((s, i) => {
    if (s && mergeable[i]) (seen.get(shapes[i]) ?? seen.set(shapes[i], []).get(shapes[i])!).push(i);
  });
  for (const group of seen.values()) {
    if (group.length < 2) continue;
    for (const i of group) {
      await inp.pause();
      const hash = new Hash64();
      hash.update(await streams[i]!.encoded());
      shapes[i] += `|${hash.digest()}`;
    }
  }

  const forced = new Set<number>();
  for (let attempt = 0; attempt < 5; attempt++) {
    const ids = new Map<string, number>();
    let cls = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      if (!mergeable[i] || forced.has(i))
        cls[i] = -1 - i; // unique
      else cls[i] = ids.get(shapes[i]) ?? ids.set(shapes[i], ids.size).get(shapes[i])!;
    }
    let count = new Set(cls).size;
    let stable = false;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      await inp.pause();
      const keys = new Map<string, number>();
      const next = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        let key = String(cls[i]);
        for (const j of refsOf[i]) key += `,${j < 0 ? 'x' : cls[j]}`;
        next[i] = keys.get(key) ?? keys.set(key, keys.size).get(key)!;
      }
      // `next` ids are dense and shared by the unique ones as well: keep uniqueness by key (cls[i] is in the key).
      cls = next;
      if (keys.size === count) {
        stable = true;
        break;
      }
      count = keys.size;
    }
    if (!stable) return new Map(); // could not prove equality: merge nothing

    const rep = new Map<number, number>();
    const out = new Map<number, number>();
    let clash = false;
    for (let i = 0; i < n; i++) {
      const r = rep.get(cls[i]);
      if (r === undefined) {
        rep.set(cls[i], i);
        continue;
      }
      const s = streams[i];
      if (s && !(await sameBytes(streams[r]!, s))) {
        forced.add(i); // a hash collision: split it off and compute again
        clash = true;
        continue;
      }
      out.set(inp.nums[i], inp.nums[r]);
    }
    if (!clash) return out;
  }
  return new Map();
}

/** Objects reachable from the catalog's /Perms and /DSS: signature-related data keeps its identity. */
export function signatureRelated(inp: { objs: Map<number, PdfObject> }, root: PdfObject | undefined): Set<number> {
  const out = new Set<number>();
  const cat = root instanceof PdfRef ? inp.objs.get(root.num) : root;
  if (!(cat instanceof PdfDict)) return out;
  const queue: number[] = [];
  const add = (r: PdfRef) => {
    if (!out.has(r.num)) {
      out.add(r.num);
      queue.push(r.num);
    }
  };
  for (const k of ['Perms', 'DSS']) {
    const v = cat.get(k);
    if (v instanceof PdfRef) add(v);
    else if (v !== undefined) collectRefs(v, add);
  }
  while (queue.length) {
    const o = inp.objs.get(queue.pop()!);
    if (o !== undefined) collectRefs(o instanceof PdfStream ? o.dict : o, add);
  }
  return out;
}

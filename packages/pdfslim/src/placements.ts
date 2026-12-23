// ISO 32000-2:2020 §8.4 (q, Q, cm), §8.8 (Do), §8.9.7 (inline images), §8.10 (form XObjects), §8.7 (patterns), §9.6.5
// (Type 3 fonts), §11.6.5.2 (soft mask groups) and §12.5.5 (annotation appearances). Finds how large each picture is drawn.
// Only the operators that move or draw pictures are followed; everything else in a content stream is passed over.
import { isLimit, PdfSlimError } from './errors.js';
import { SizedLru } from './pdf/cache.js';
import type { PdfDocument } from './pdf/document.js';
import { decodeStream } from './pdf/filters/index.js';
import { isDelim, isWhite, Lexer } from './pdf/lexer.js';
import { PdfDict, PdfRef, PdfStream, asList, type PdfObject } from './pdf/objects.js';

export interface Placements {
  /** Image object number to the resolution (pixels per inch) of its largest placement; 0 when drawn at no size. */
  images: Map<number, number>;
  /** Images also used where their drawn size is not known: annotations, patterns, Type 3 glyphs, soft mask groups. */
  unknownSize: Set<number>;
  inline: number;
}

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `m` applied first, then `ctm` (§8.3.4). */
const concat = (m: Matrix, ctm: Matrix): Matrix => [
  m[0] * ctm[0] + m[1] * ctm[2],
  m[0] * ctm[1] + m[1] * ctm[3],
  m[2] * ctm[0] + m[3] * ctm[2],
  m[2] * ctm[1] + m[3] * ctm[3],
  m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
  m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
];

/** Operators read on one page, its forms included, shared by the recursion. */
interface Budget {
  ops: number;
}

class Truncated extends Error {}

/** False when `value` is a reference that was seen before. */
function first(seen: Set<number>, value: PdfObject | undefined): boolean {
  if (!(value instanceof PdfRef)) return true;
  if (seen.has(value.num)) return false;
  seen.add(value.num);
  return true;
}

/** Moves the lexer past an inline image (after its BI) to the end of its EI. */
function skipInlineImage(content: Uint8Array, lex: Lexer): void {
  let length: number | undefined;
  let key = '';
  for (;;) {
    const t = lex.next();
    if (t.t === 'eof') return;
    if (t.t === 'kw' && t.v === 'ID') break;
    if (t.t === 'num' && (key === 'L' || key === 'Length')) length = t.v;
    key = t.t === 'name' ? t.v : '';
  }
  // One white-space byte separates ID from the data.
  let p = lex.pos + 1;
  if (length !== undefined && length >= 0) p += length;
  for (; p + 1 < content.length; p++) {
    if (content[p] !== 0x45 || content[p + 1] !== 0x49 || !isWhite(content[p - 1])) continue;
    const after = content[p + 2];
    if (after !== undefined && !isWhite(after) && !isDelim(after)) continue;
    // Binary data can hold "EI" by chance: what follows the real one reads as content.
    const next = content.subarray(p + 2, p + 12);
    if (next.every((b) => isWhite(b) || (b >= 0x20 && b < 0x7f))) {
      lex.pos = p + 2;
      return;
    }
  }
  lex.pos = content.length;
}

class Walker {
  readonly found: Placements = { images: new Map(), unknownSize: new Set(), inline: 0 };
  private readonly forms = new SizedLru<number, Uint8Array>(16 * 1024 * 1024);
  /** Object numbers already followed, so that shared and circular resources are looked at once. */
  private readonly followed = { all: new Set<number>(), special: new Set<number>(), objects: new Set<number>() };

  constructor(private readonly doc: PdfDocument) {}

  private async decoded(stream: PdfStream): Promise<Uint8Array> {
    return decodeStream(stream.dict, await stream.encoded(), this.doc.limits);
  }

  private async pageContent(page: PdfDict): Promise<Uint8Array> {
    const contents = await this.doc.resolve(page.get('Contents'));
    const parts: Uint8Array[] = [];
    let length = 0;
    for (const item of asList(contents)) {
      const stream = await this.doc.stream(item);
      if (!stream) continue;
      const data = await this.decoded(stream);
      parts.push(data);
      length += data.length + 1;
      if (length > this.doc.limits.maxDecodedBytes) throw new PdfSlimError('limit', 'A page is too large.');
    }
    const all = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
      all[at++] = 0x0a; // streams are separate tokens (§7.8.2)
    }
    return all;
  }

  async page(dict: PdfDict, resources: PdfObject | undefined): Promise<void> {
    const unit = await this.doc.resolve(dict.get('UserUnit'));
    const scale = typeof unit === 'number' && unit > 0 ? unit : 1;
    try {
      const content = await this.pageContent(dict);
      await this.run(content, resources, [scale, 0, 0, scale, 0, 0], { ops: 0 }, new Set());
    } catch (e) {
      if (isLimit(e) || e instanceof Truncated || e instanceof PdfSlimError) await this.markAll(resources);
      else throw e;
    }
    await this.special(resources);
    await this.appearances(dict);
  }

  private async run(
    content: Uint8Array,
    resources: PdfObject | undefined,
    start: Matrix,
    budget: Budget,
    active: Set<number>,
  ): Promise<void> {
    const xobjects = await this.doc.dict((await this.doc.dict(resources))?.get('XObject'));
    const stack: Matrix[] = [];
    let ctm = start;
    let numbers: number[] = [];
    let name: string | undefined;
    const lex = new Lexer(content);
    for (;;) {
      const t = lex.next();
      if (t.t === 'eof') return;
      if (t.t === 'num') {
        numbers.push(t.v);
        if (numbers.length > 6) numbers.shift();
      } else if (t.t === 'name') name = t.v;
      if (t.t !== 'kw') continue;
      if (++budget.ops > this.doc.limits.maxOpsPerPage) throw new Truncated();
      if (t.v === 'q') stack.push(ctm);
      else if (t.v === 'Q') ctm = stack.pop() ?? ctm;
      else if (t.v === 'cm' && numbers.length === 6) ctm = concat(numbers as unknown as Matrix, ctm);
      else if (t.v === 'BI') {
        skipInlineImage(content, lex);
        this.found.inline++;
      } else if (t.v === 'Do' && name !== undefined)
        await this.draw(xobjects?.get(name), resources, ctm, budget, active);
      numbers = [];
      name = undefined;
    }
  }

  private async draw(
    ref: PdfObject | undefined,
    resources: PdfObject | undefined,
    ctm: Matrix,
    budget: Budget,
    active: Set<number>,
  ): Promise<void> {
    if (!(ref instanceof PdfRef)) return;
    const stream = await this.doc.stream(ref);
    if (!stream) return;
    const subtype = stream.dict.name('Subtype');
    if (subtype === 'Image') await this.place(ref.num, stream.dict, ctm);
    else if (subtype === 'Form' && !active.has(ref.num)) {
      const own = stream.dict.get('Resources') ?? resources;
      if (active.size >= this.doc.limits.maxFormDepth) return this.markAll(own);
      const m = await this.doc.resolve(stream.dict.get('Matrix'));
      const matrix = Array.isArray(m) && m.length === 6 && m.every((v) => typeof v === 'number') ? m : IDENTITY;
      let content = this.forms.get(ref.num);
      if (!content) {
        content = await this.decoded(stream);
        this.forms.set(ref.num, content, content.length);
      }
      await this.special(own);
      active.add(ref.num);
      await this.run(content, own, concat(matrix as Matrix, ctm), budget, active);
      active.delete(ref.num);
    }
  }

  private async place(num: number, dict: PdfDict, m: Matrix): Promise<void> {
    const width = await this.doc.resolve(dict.get('Width'));
    const height = await this.doc.resolve(dict.get('Height'));
    const inchesWide = Math.hypot(m[0], m[1]) / 72;
    const inchesHigh = Math.hypot(m[2], m[3]) / 72;
    const known = typeof width === 'number' && typeof height === 'number' && inchesWide > 1e-6 && inchesHigh > 1e-6;
    const ppi = known ? Math.max(width / inchesWide, height / inchesHigh) : 0;
    const before = this.found.images.get(num);
    this.found.images.set(num, before ? (ppi ? Math.min(before, ppi) : before) : ppi);
  }

  /** Marks every image reachable from a resource dictionary as drawn at an unknown size. */
  private async markAll(resources: PdfObject | undefined, depth = 0): Promise<void> {
    if (!first(this.followed.all, resources)) return;
    const res = await this.doc.dict(resources);
    if (!res || depth > this.doc.limits.maxFormDepth) return;
    const xobjects = await this.doc.dict(res.get('XObject'));
    for (const ref of xobjects?.values() ?? []) await this.markObject(ref, resources, depth);
    await this.special(resources, depth);
  }

  /** An image, or a stream with resources of its own (form, pattern). */
  private async markObject(ref: PdfObject, parent: PdfObject | undefined, depth: number): Promise<void> {
    if (!first(this.followed.objects, ref)) return;
    const stream = await this.doc.stream(ref);
    if (!stream) return;
    if (stream.dict.name('Subtype') === 'Image') {
      if (ref instanceof PdfRef) this.found.unknownSize.add(ref.num);
      return;
    }
    const own = stream.dict.get('Resources');
    if (own !== undefined) return this.markAll(own, depth + 1);
    // Without resources of its own a stream uses its parent's (older files do this): mark only what it draws.
    const xobjects = await this.doc.dict((await this.doc.dict(parent))?.get('XObject'));
    if (!xobjects || depth > this.doc.limits.maxFormDepth) return;
    for (const name of await this.drawnNames(stream)) {
      const drawn = xobjects.get(name);
      if (drawn) await this.markObject(drawn, parent, depth + 1);
    }
  }

  private async drawnNames(stream: PdfStream): Promise<Set<string>> {
    const names = new Set<string>();
    try {
      const lex = new Lexer(await this.decoded(stream));
      let name = '';
      for (let t = lex.next(); t.t !== 'eof'; t = lex.next()) {
        if (t.t === 'name') name = t.v;
        else if (t.t === 'kw' && t.v === 'Do') names.add(name);
      }
    } catch (e) {
      // A shading pattern dictionary or damaged data draws nothing that can be told.
      if (!(e instanceof PdfSlimError) || isLimit(e)) throw e;
    }
    return names;
  }

  /** The parts of a resource dictionary that draw at a size this walk does not follow. */
  private async special(resources: PdfObject | undefined, depth = 0): Promise<void> {
    if (!first(this.followed.special, resources)) return;
    const res = await this.doc.dict(resources);
    if (!res) return;
    for (const pattern of (await this.doc.dict(res.get('Pattern')))?.values() ?? [])
      await this.markObject(pattern, resources, depth);
    for (const value of (await this.doc.dict(res.get('Font')))?.values() ?? []) {
      if (!first(this.followed.objects, value)) continue;
      const font = await this.doc.dict(value);
      if (font?.name('Subtype') === 'Type3') await this.markAll(font.get('Resources') ?? resources, depth + 1);
    }
    for (const value of (await this.doc.dict(res.get('ExtGState')))?.values() ?? []) {
      const mask = await this.doc.dict((await this.doc.dict(value))?.get('SMask'));
      const group = mask?.get('G');
      if (group) await this.markObject(group, resources, depth);
    }
  }

  private async appearances(page: PdfDict): Promise<void> {
    for (const item of asList(await this.doc.resolve(page.get('Annots')))) {
      const ap = await this.doc.dict((await this.doc.dict(item))?.get('AP'));
      for (const value of ap?.values() ?? []) {
        const entry = await this.doc.resolve(value);
        // One appearance stream, or a dictionary of them by state.
        const states = entry instanceof PdfDict ? [...entry.values()] : [value];
        for (const state of states) await this.markObject(state, undefined, 0);
      }
    }
  }
}

/** Walks every page. `onPage` is called after each one and may reject to cancel. */
export async function findPlacements(doc: PdfDocument, onPage: (done: number) => Promise<void>): Promise<Placements> {
  const walker = new Walker(doc);
  let done = 0;
  for (const page of doc.pages) {
    await walker.page(page.dict, page.resources);
    await onPage(++done / doc.pages.length);
  }
  return walker.found;
}

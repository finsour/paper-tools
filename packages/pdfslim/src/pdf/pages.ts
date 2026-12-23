// ISO 32000-2:2020 §7.7.3 (page tree; /Kids, not /Count, is followed) and §7.7.3.4 (inherited attributes).
import { isLimit, PdfSlimError } from '../errors.js';
import type { Limits } from '../types.js';
import { PdfRef, dictOf, type PdfDict, type PdfObject } from './objects.js';

export type Resolve = (o: PdfObject | undefined) => Promise<PdfObject | undefined>;

export interface Page {
  dict: PdfDict;
  /** The page's own or inherited /Resources. */
  resources: PdfObject | undefined;
}

interface Frame {
  kids: PdfObject[];
  i: number;
  resources: PdfObject | undefined;
}

/**
 * Walks the page tree from the catalog's /Pages entry. Broken kids (missing, not dictionaries, cycles, listed twice) are
 * skipped and counted in `skipped`.
 */
export async function walkPages(
  pagesEntry: PdfObject | undefined,
  resolve: Resolve,
  limits: Limits,
): Promise<{ pages: Page[]; skipped: number }> {
  const pages: Page[] = [];
  let skipped = 0;
  const root = dictOf(await resolve(pagesEntry));
  if (!root) return { pages, skipped };
  const seen = new Set<number>();
  if (pagesEntry instanceof PdfRef) seen.add(pagesEntry.num);
  const kidsOf = async (d: PdfDict): Promise<PdfObject[]> => {
    const k = await resolve(d.get('Kids'));
    return Array.isArray(k) ? k : [];
  };
  const stack: Frame[] = [{ kids: await kidsOf(root), i: 0, resources: root.get('Resources') }];
  while (stack.length) {
    const f = stack[stack.length - 1];
    if (f.i >= f.kids.length) {
      stack.pop();
      continue;
    }
    const kid = f.kids[f.i++];
    if (!(kid instanceof PdfRef) || seen.has(kid.num)) {
      skipped++;
      continue;
    }
    seen.add(kid.num);
    let dict: PdfDict | undefined;
    try {
      dict = dictOf(await resolve(kid));
    } catch (e) {
      if (isLimit(e)) throw e;
    }
    if (!dict) {
      skipped++;
      continue;
    }
    const type = dict.name('Type');
    const resources = dict.get('Resources') ?? f.resources;
    if (type === 'Pages' || (type !== 'Page' && Array.isArray(await resolve(dict.get('Kids'))))) {
      if (stack.length >= limits.maxPageTreeDepth)
        throw new PdfSlimError('limit', 'The page tree is nested too deeply.');
      stack.push({ kids: await kidsOf(dict), i: 0, resources });
    } else pages.push({ dict, resources });
  }
  return { pages, skipped };
}

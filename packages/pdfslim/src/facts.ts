// Things about a document that decide what may be done with it: signatures (ISO 32000-2 §12.8) and PDF/A claims.
import { isLimit } from './errors.js';
import type { PdfDocument } from './pdf/document.js';
import { decodeStream } from './pdf/filters/index.js';
import { PdfRef, asList, type PdfDict, type PdfObject } from './pdf/objects.js';

/** A signature field with a value that covers bytes of the file, or a certification (DocMDP). */
export async function isSigned(doc: PdfDocument): Promise<boolean> {
  const perms = await doc.dict(doc.catalog.get('Perms'));
  if (perms?.has('DocMDP')) return true;

  const seen = new Set<number>();
  const signs = async (field: PdfDict, type: string | undefined): Promise<boolean> => {
    const own = field.name('FT') ?? type;
    if (own === 'Sig' && (await doc.dict(field.get('V')))?.has('ByteRange')) return true;
    return search(await doc.resolve(field.get('Kids')), own);
  };
  const search = async (list: PdfObject | undefined, type?: string): Promise<boolean> => {
    for (const item of asList(list)) {
      if (item instanceof PdfRef) {
        if (seen.has(item.num)) continue;
        seen.add(item.num);
      }
      const field = await doc.dict(item);
      if (field && (await signs(field, type))) return true;
    }
    return false;
  };

  const form = await doc.dict(doc.catalog.get('AcroForm'));
  if (await search(await doc.resolve(form?.get('Fields')))) return true;
  // Widgets that no field list names.
  for (const page of doc.pages) if (await search(await doc.resolve(page.dict.get('Annots')))) return true;
  return false;
}

/** The part of PDF/A the XMP metadata claims (1, 2, 3 or 4), or undefined. */
export async function pdfaPart(doc: PdfDocument): Promise<number | undefined> {
  const metadata = await doc.stream(doc.catalog.get('Metadata'));
  if (!metadata) return undefined;
  try {
    const xml = new TextDecoder().decode(decodeStream(metadata.dict, await metadata.encoded(), doc.limits));
    const claim = /pdfaid:part\s*(?:>|=\s*["'])\s*(\d)/.exec(xml);
    return claim ? Number(claim[1]) : undefined;
  } catch (e) {
    if (isLimit(e)) throw e;
    return undefined;
  }
}

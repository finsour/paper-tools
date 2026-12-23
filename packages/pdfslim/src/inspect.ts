import { isSigned } from './facts.js';
import { findPlacements } from './placements.js';
import { guarded, inputBytes } from './session.js';
import type { InspectOptions, PdfFacts, PdfInput } from './types.js';
import { PdfDocument } from './pdf/document.js';

/** What a file holds, without changing it. */
export function inspectPdf(input: PdfInput, options: InspectOptions = {}): Promise<PdfFacts> {
  return guarded(undefined, async () => {
    const doc = await PdfDocument.open(await inputBytes(input), options);
    const { images, unknownSize, inline } = await findPlacements(doc, async () => {});
    return {
      pages: doc.pages.length,
      images: new Set([...images.keys(), ...unknownSize]).size + inline,
      encrypted: doc.handler !== undefined,
      signed: await isSigned(doc),
    };
  });
}

import { PdfSlimError } from './errors.js';
import { isSigned, pdfaPart } from './facts.js';
import { ImageJob, type ImagesResult } from './images/job.js';
import { findPlacements } from './placements.js';
import { guarded, inputBytes, pauser } from './session.js';
import { ladder, type Step } from './settings.js';
import { fit, type Attempt } from './target.js';
import type { CompressOptions, CompressResult, PdfInput, Progress } from './types.js';
import { ChangeSet } from './pdf/changes.js';
import { PdfDocument } from './pdf/document.js';
import { writeDocument, type RecompressCache } from './pdf/writer/index.js';

/** Where the steps end, as fractions of the whole job. */
const READ = 0.1;
const WRITTEN = 0.97;

interface Output {
  data: Uint8Array;
  images: ImagesResult['images'];
}

function progressReporter(onProgress: CompressOptions['onProgress']) {
  let last = 0;
  return (fraction: number, step: Progress['step']) => {
    last = Math.max(last, Math.min(1, fraction));
    onProgress?.({ fraction: last, step });
  };
}

async function sameDocument(data: Uint8Array, pages: number, options: CompressOptions): Promise<boolean> {
  try {
    const doc = await PdfDocument.open(data, { password: options.password, limits: options.limits });
    return doc.pages.length === pages;
  } catch {
    return false;
  }
}

async function compress(input: PdfInput, options: CompressOptions): Promise<CompressResult> {
  const { level = 'balanced', targetBytes, signal } = options;
  if (targetBytes !== undefined && !(targetBytes > 0))
    throw new PdfSlimError('unsupported', 'targetBytes must be a positive number.');
  const report = progressReporter(options.onProgress);
  const pause = pauser(signal);
  signal?.throwIfAborted();
  const bytes = await inputBytes(input);
  report(0, 'reading');

  const doc = await PdfDocument.open(bytes, { password: options.password, limits: options.limits });
  if (options.signed !== 'allow' && (await isSigned(doc)))
    throw new PdfSlimError(
      'signed',
      'This file is signed and any change breaks the signature. Pass signed: "allow" to compress it anyway.',
    );
  const part = await pdfaPart(doc);
  const placements = await findPlacements(doc, async (done) => {
    await pause();
    report(done * READ, 'reading');
  });

  const result = (data: Uint8Array, images: ImagesResult['images']): CompressResult => {
    const changed = data !== bytes;
    report(1, 'writing');
    return {
      data,
      originalSize: bytes.length,
      size: data.length,
      changed,
      ...(targetBytes === undefined ? {} : { reachedTarget: data.length <= targetBytes }),
      report: { images: changed ? images : { ...images, changed: 0 }, repaired: doc.repaired },
    };
  };
  const found = placements.inline + new Set([...placements.images.keys(), ...placements.unknownSize]).size;
  if (targetBytes !== undefined && bytes.length <= targetBytes)
    return result(bytes, { found, changed: 0, skipped: [] });

  const job = await ImageJob.create(doc, placements, pause);
  const cache: RecompressCache = new Map();
  let done = READ;
  const attempt = async (step: Step): Promise<Attempt<Output>> => {
    // How many rungs will be tried is not known: each one takes a share of what is left.
    const from = done;
    const span = (WRITTEN - from) * (targetBytes === undefined ? 1 : 0.6);
    done = from + span;
    const changes = new ChangeSet(doc.maxObjectNumber);
    const images = await job.run(step.images, changes, async (f) => {
      await pause();
      report(from + span * 0.8 * f, 'images');
    });
    const data = await writeDocument(doc, changes, {
      // PDF/A-1 forbids object streams (ISO 19005-1); it allows the image filters used here.
      objectStreams: part !== 1,
      recompress: step.recompress,
      // JBIG2 needs PDF 1.4.
      minVersion: parseFloat(doc.version) < 1.4 ? '1.4' : doc.version,
      cache,
      pause,
      onProgress: (f) => report(from + span * (0.8 + 0.2 * f), 'writing'),
    });
    return { size: data.length, imageBytes: images.bytes, value: { data, images: images.images } };
  };

  const steps = ladder(level, options.images);
  const output =
    targetBytes === undefined ? (await attempt(steps[0])).value : (await fit(steps, targetBytes, attempt)).result.value;
  const smaller = output.data.length < bytes.length && (await sameDocument(output.data, doc.pages.length, options));
  signal?.throwIfAborted();
  return result(smaller ? output.data : bytes, output.images);
}

/**
 * Makes a PDF smaller: pictures are resampled and recompressed, duplicate objects are merged and the file is written
 * compactly. Text, fonts and links stay as they are. The result is never larger than the input.
 */
export function compressPdf(input: PdfInput, options: CompressOptions = {}): Promise<CompressResult> {
  return guarded(options.signal, () => compress(input, options));
}

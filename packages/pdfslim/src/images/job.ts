// The pictures of one document: which there are, and their replacements under a setting. Pictures are found once, decoded
// once (up to a memory budget) and can then be tried at several settings.
import { isLimit, PdfSlimError } from '../errors.js';
import type { Placements } from '../placements.js';
import type { CompressReport, SkipReason } from '../types.js';
import type { ChangeSet } from '../pdf/changes.js';
import type { PdfDocument } from '../pdf/document.js';
import { PdfRef, PdfStream, type PdfDict } from '../pdf/objects.js';
import { serialize } from '../pdf/serialize.js';
import { imageInfo } from './info.js';
import { readSamples, type Samples } from './read.js';
import { isBilevel, replaceImage, type ImageSource, type Replacement, type Setting } from './replace.js';

/** Smaller pictures are not worth it. 1-bit pictures compress so well that their limit is lower. */
const MIN_BYTES = 8 * 1024;
const MIN_BILEVEL_BYTES = 512;
/** Decoded samples kept between settings; beyond this a picture is decoded again. */
const SAMPLE_BUDGET = 200 * 1024 * 1024;

interface Picture {
  /** Object numbers of identical copies: they share one replacement. */
  copies: number[];
  source: ImageSource;
  /** A mask of another picture: only its lossless 1-bit form is changed, and it is not reported. */
  isMask: boolean;
}

export interface ImagesResult {
  images: CompressReport['images'];
  /** Encoded bytes of all pictures handled, replaced or not: the part of the file a setting changes. */
  bytes: number;
}

/** FNV-1a, a cache key only: equal keys also need equal dictionaries, lengths and resolutions. */
function fnv1a(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return h >>> 0;
}

const reasonFor = (e: unknown): SkipReason => {
  if (isLimit(e)) return 'too-large';
  return e instanceof PdfSlimError && e.code === 'unsupported' ? 'unsupported-filter' : 'unreadable';
};

export class ImageJob {
  private readonly pictures: Picture[] = [];
  /** Skips that no setting changes. */
  private readonly fixed: SkipReason[] = [];
  private found = 0;
  private sampleBytes = 0;

  private constructor(private readonly doc: PdfDocument) {}

  static async create(doc: PdfDocument, placements: Placements, pause: () => Promise<void>): Promise<ImageJob> {
    const job = new ImageJob(doc);
    await job.collect(placements, pause);
    return job;
  }

  private async collect({ images, unknownSize, inline }: Placements, pause: () => Promise<void>): Promise<void> {
    const nums = new Set([...images.keys(), ...unknownSize]);
    this.found = nums.size + inline;
    for (let i = 0; i < inline; i++) this.fixed.push('inline');

    // A mask belongs to its image: it is resampled with it, and alone only its lossless 1-bit form changes.
    const masks = new Map<number, PdfStream>();
    for (const num of nums) {
      const dict = (await this.doc.stream(await this.doc.get(num)))?.dict;
      for (const value of [dict?.get('SMask'), dict?.get('Mask')]) {
        const stream = value instanceof PdfRef ? await this.doc.stream(value) : undefined;
        if (value instanceof PdfRef && stream) masks.set(value.num, stream);
      }
    }

    const byContent = new Map<string, Picture>();
    for (const num of nums) {
      await pause();
      if (masks.has(num)) {
        this.fixed.push('mask');
        continue;
      }
      try {
        const stream = await this.doc.stream(await this.doc.get(num));
        if (!stream || stream.dict.name('Subtype') !== 'Image') {
          this.fixed.push('unreadable');
          continue;
        }
        const unknown = unknownSize.has(num);
        const ppi = unknown ? 0 : images.get(num)!;
        const result = await this.picture(stream, ppi, 'image');
        // Without a drawn size only lossless work is safe.
        if (typeof result === 'string' || (unknown && !isBilevel(result.info))) {
          this.fixed.push(typeof result === 'string' ? result : 'unknown-size');
          continue;
        }
        const encoded = await stream.encoded();
        const key = `${ppi.toFixed(2)} ${fnv1a(encoded)} ${encoded.length} ${serializeDict(stream.dict)}`;
        const twin = byContent.get(key);
        if (twin) twin.copies.push(num);
        else {
          const picture = { copies: [num], source: result, isMask: false };
          byContent.set(key, picture);
          this.pictures.push(picture);
        }
      } catch (e) {
        this.fixed.push(reasonFor(e));
      }
    }

    for (const [num, stream] of masks) {
      try {
        const soft = stream.dict.get('ImageMask') !== true;
        const result = await this.picture(stream, 0, soft ? 'image' : 'mask');
        if (typeof result !== 'string' && isBilevel(result.info))
          this.pictures.push({ copies: [num], source: result, isMask: true });
      } catch {
        // an unreadable mask stays as it is
      }
    }
  }

  private async picture(stream: PdfStream, ppi: number, kind: 'image' | 'mask'): Promise<ImageSource | SkipReason> {
    const info = await imageInfo(this.doc, stream.dict, kind);
    if (typeof info === 'string') return info;
    const colorKey = Array.isArray(await this.doc.resolve(stream.dict.get('Mask')));
    if (colorKey) return 'unsupported-color';
    if (stream.dict.has('SMaskInData')) return 'unsupported-filter';
    const encodedLength = (await stream.encoded()).length;
    if (encodedLength < (isBilevel(info) ? MIN_BILEVEL_BYTES : MIN_BYTES)) return 'already-small';

    let cached: Samples | undefined;
    const samples = async (): Promise<Samples> => {
      if (cached) return cached;
      const read = await readSamples(this.doc, stream, info);
      if (this.sampleBytes + read.data.length <= SAMPLE_BUDGET) {
        cached = read;
        this.sampleBytes += read.data.length;
      }
      return read;
    };
    return { stream, info, ppi, encodedLength, samples };
  }

  /** Puts the replacements for `setting` into `changes`. */
  async run(setting: Setting, changes: ChangeSet, pause: (done: number) => Promise<void>): Promise<ImagesResult> {
    const skipped = new Map<SkipReason, number>();
    const skip = (reason: SkipReason, count = 1) => skipped.set(reason, (skipped.get(reason) ?? 0) + count);
    for (const reason of this.fixed) skip(reason);
    let changed = 0;
    let bytes = 0;
    let done = 0;
    for (const { copies, source, isMask } of this.pictures) {
      await pause(done++ / this.pictures.length);
      let outcome: Replacement | SkipReason | undefined;
      try {
        outcome = await replaceImage(this.doc, source, setting);
      } catch (e) {
        outcome = reasonFor(e);
      }
      if (
        typeof outcome === 'object' &&
        outcome.size >= source.encodedLength + (await maskBytes(this.doc, source, outcome))
      )
        outcome = 'not-smaller';
      if (typeof outcome !== 'object') {
        bytes += source.encodedLength * copies.length;
        if (outcome && !isMask) skip(outcome, copies.length);
        continue;
      }
      bytes += outcome.size;
      if (!isMask) changed += copies.length;
      apply(changes, copies, outcome);
    }
    const list = [...skipped].map(([reason, count]) => ({ reason, count }));
    return { images: { found: this.found, changed, skipped: list }, bytes };
  }
}

const serializeDict = (dict: PdfDict): string => String.fromCharCode(...serialize(dict).subarray(0, 4096));

/** Encoded bytes of the masks that the replacement makes anew. */
async function maskBytes(doc: PdfDocument, source: ImageSource, replacement: Replacement): Promise<number> {
  let bytes = 0;
  if (replacement.smask) bytes += (await (await doc.stream(source.stream.dict.get('SMask')))!.encoded()).length;
  if (replacement.mask) bytes += (await (await doc.stream(source.stream.dict.get('Mask')))!.encoded()).length;
  return bytes;
}

function apply(changes: ChangeSet, copies: number[], { image, smask, mask }: Replacement): void {
  const dict = image.dict.clone();
  if (smask) dict.set('SMask', changes.add(smask));
  if (mask) dict.set('Mask', changes.add(mask));
  const replaced = new PdfStream(dict, image.encoded);
  for (const num of copies) changes.set(num, replaced);
}

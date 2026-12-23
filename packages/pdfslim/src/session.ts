// What compressPdf and inspectPdf share: reading the input, and errors that are always a PdfSlimError.
import { PdfSlimError } from './errors.js';
import type { PdfInput } from './types.js';

export async function inputBytes(input: PdfInput): Promise<Uint8Array> {
  if (input instanceof Uint8Array) {
    // A plain view: Node's Buffer changes what slice() means.
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  return new Uint8Array(await input.arrayBuffer());
}

/** Runs `work`; anything unexpected that a broken file causes becomes a 'damaged' error. Cancelling stays as it is. */
export async function guarded<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (signal?.aborted) throw signal.reason;
    if (e instanceof PdfSlimError) throw e;
    if (e instanceof RangeError)
      throw new PdfSlimError('limit', 'The file needs more memory or nesting than is possible.');
    throw new PdfSlimError(
      'damaged',
      e instanceof Error ? `The file could not be read (${e.message}).` : 'The file could not be read.',
    );
  }
}

/** Longest stretch of work before other events, such as a cancel message, get a turn. */
const SLICE_MS = 50;

/** A function to call between pieces of work: throws when cancelled, and lets other events run now and then. */
export function pauser(signal: AbortSignal | undefined): () => Promise<void> {
  let last = Date.now();
  return async () => {
    signal?.throwIfAborted();
    if (Date.now() - last < SLICE_MS) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    last = Date.now();
  };
}

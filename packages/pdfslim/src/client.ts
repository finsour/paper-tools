// The same two functions as the main entry, run in a worker.
import { PdfSlimError } from './errors.js';
import type { Request, Response } from './protocol.js';
import type { CompressOptions, CompressResult, InspectOptions, PdfFacts, PdfInput } from './types.js';

export interface CompressorOptions {
  /** A worker running '@finsour/pdfslim/worker', or a function that makes one. Default: the packaged worker. */
  worker?: Worker | (() => Worker);
}

export interface Compressor {
  compress(input: PdfInput, options?: CompressOptions): Promise<CompressResult>;
  inspect(input: PdfInput, options?: InspectOptions): Promise<PdfFacts>;
  /** Stops the worker and rejects the calls that are still open. */
  close(): void;
}

interface Call {
  resolve(result: CompressResult | PdfFacts): void;
  reject(reason: unknown): void;
  onProgress: CompressOptions['onProgress'];
}

/** The caller keeps the input: the worker gets a copy it can own. A Blob is passed as it is. */
function copyOf(input: PdfInput): { input: PdfInput; transfer: Transferable[] } {
  if (input instanceof ArrayBuffer) {
    const copy = input.slice(0);
    return { input: copy, transfer: [copy] };
  }
  if (input instanceof Uint8Array) {
    const copy = new Uint8Array(input);
    return { input: copy, transfer: [copy.buffer] };
  }
  return { input, transfer: [] };
}

export function createCompressor(options: CompressorOptions = {}): Compressor {
  const calls = new Map<number, Call>();
  let worker: Worker | undefined;
  let lastId = 0;
  /** A worker that was handed in cannot be started again. */
  let spent = false;

  const failAll = (reason: unknown) => {
    for (const call of calls.values()) call.reject(reason);
    calls.clear();
  };

  const stop = () => {
    spent ||= worker !== undefined && worker === options.worker;
    worker?.terminate();
    worker = undefined;
  };

  const receive = ({ data }: MessageEvent<Response>) => {
    const call = calls.get(data.id);
    if (!call) return;
    if (data.type === 'progress') return call.onProgress?.(data.progress);
    calls.delete(data.id);
    if (data.type === 'done') call.resolve(data.result);
    else call.reject(data.code ? new PdfSlimError(data.code, data.message) : new Error(data.message));
  };

  const start = (): Worker => {
    if (worker) return worker;
    if (spent)
      throw new PdfSlimError('unsupported', 'The worker that was passed in has stopped. Create a new compressor.');
    const own = options.worker;
    if (typeof own === 'function') worker = own();
    else worker = own ?? new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = receive;
    worker.onerror = () => {
      stop();
      failAll(
        new PdfSlimError('limit', 'The worker stopped, most often because the file needs more memory than there is.'),
      );
    };
    return worker;
  };

  const call = <T extends CompressResult | PdfFacts>(
    request: (id: number, input: PdfInput) => Request,
    input: PdfInput,
    signal?: AbortSignal,
    onProgress?: CompressOptions['onProgress'],
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      signal?.throwIfAborted();
      const id = ++lastId;
      const target = start();
      const abort = () => {
        calls.delete(id);
        target.postMessage({ type: 'cancel', id } satisfies Request);
        reject(signal!.reason);
      };
      const settle = () => signal?.removeEventListener('abort', abort);
      signal?.addEventListener('abort', abort, { once: true });
      calls.set(id, {
        resolve: (result) => {
          settle();
          resolve(result as T);
        },
        reject: (reason) => {
          settle();
          reject(reason);
        },
        onProgress,
      });
      const copy = copyOf(input);
      target.postMessage(request(id, copy.input), copy.transfer);
    });

  return {
    compress(input, { signal, onProgress, ...rest } = {}) {
      return call((id, copy) => ({ type: 'compress', id, input: copy, options: rest }), input, signal, onProgress);
    },
    inspect(input, rest = {}) {
      return call((id, copy) => ({ type: 'inspect', id, input: copy, options: rest }), input);
    },
    close() {
      stop();
      failAll(new DOMException('The compressor was closed.', 'AbortError'));
    },
  };
}

// A typed, promise-based wrapper around the worker.
import { ScanError } from './errors.js';
import type { CleanRequest, CleanResponse, WorkerImage } from './protocol.js';
import type { CleanOptions, CleanResult } from './types.js';

export type { WorkerImage } from './protocol.js';

export interface CleanerOptions {
  /** A worker running `scanclean/worker`, or a function that starts one. */
  worker?: Worker | (() => Worker);
}

export interface Cleaner {
  /** `cleanScan` in the worker. The caller keeps the picture: pixels are copied. */
  clean(image: WorkerImage, options?: CleanOptions): Promise<CleanResult>;
  /** Stops the worker and rejects the calls that are still open. */
  close(): void;
}

interface Call {
  resolve(result: CleanResult): void;
  reject(reason: unknown): void;
}

const startWorker = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

/** A copy of the pixels with a buffer of their own, so that it can be moved to the worker. */
function copyOf(image: WorkerImage): { image: WorkerImage; transfer: Transferable[] } {
  if (!('data' in image)) return { image, transfer: [] };
  const data = new Uint8ClampedArray(image.data);
  return { image: { width: image.width, height: image.height, data }, transfer: [data.buffer] };
}

export function createCleaner(options: CleanerOptions = {}): Cleaner {
  const source = options.worker ?? startWorker;
  const calls = new Map<number, Call>();
  let worker: Worker | undefined;
  let lastId = 0;
  let closed = false;

  const failAll = (reason: Error) => {
    for (const call of [...calls.values()]) call.reject(reason);
  };

  const onMessage = ({ data }: MessageEvent<CleanResponse>) => {
    const call = calls.get(data.id);
    if (!call) return;
    if ('result' in data) return call.resolve(data.result);
    const { name, message, code } = data.error;
    call.reject(code ? new ScanError(code, message) : Object.assign(new Error(message), { name }));
  };

  const onCrash = (event: Event) => {
    // A worker that was handed in cannot be started again, so it stays in use.
    if (typeof source === 'function') {
      worker?.terminate();
      worker = undefined;
    }
    failAll(new Error(`The scan worker failed: ${(event as ErrorEvent).message || 'it could not be run'}`));
  };

  const connect = (): Worker => {
    const next = typeof source === 'function' ? source() : source;
    next.addEventListener('message', onMessage);
    next.addEventListener('error', onCrash);
    next.addEventListener('messageerror', onCrash);
    return next;
  };

  return {
    async clean(image, { signal, ...rest } = {}) {
      signal?.throwIfAborted();
      if (closed) throw new Error('This cleaner is closed. Create a new one.');
      worker ??= connect();
      const id = ++lastId;
      const copy = copyOf(image);
      const request: CleanRequest = { id, image: copy.image, options: rest };
      const target = worker;
      return new Promise<CleanResult>((resolve, reject) => {
        const settle = () => {
          calls.delete(id);
          signal?.removeEventListener('abort', onAbort);
        };
        const fail = (reason: unknown) => {
          settle();
          reject(reason);
        };
        // The worker finishes its work; the late answer finds no call and is dropped.
        const onAbort = () => fail(signal!.reason);
        signal?.addEventListener('abort', onAbort);
        calls.set(id, {
          resolve: (result) => {
            settle();
            resolve(result);
          },
          reject: fail,
        });
        try {
          target.postMessage(request, copy.transfer);
        } catch (error) {
          fail(error);
        }
      });
    },
    close() {
      closed = true;
      // A worker that was handed in is stopped even if no call used it yet.
      (typeof source === 'function' ? worker : source)?.terminate();
      worker = undefined;
      failAll(new Error('The cleaner was closed.'));
    },
  };
}

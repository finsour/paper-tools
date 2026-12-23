// The worker behind client.ts.
import { compressPdf } from './compress.js';
import { PdfSlimError } from './errors.js';
import { inspectPdf } from './inspect.js';
import type { Request, Response } from './protocol.js';

interface Scope {
  onmessage: ((event: { data: Request }) => void) | null;
  postMessage(message: Response, transfer?: Transferable[]): void;
}

const scope = globalThis as unknown as Scope;
const running = new Map<number, AbortController>();

async function handle(request: Exclude<Request, { type: 'cancel' }>): Promise<void> {
  const { id } = request;
  const controller = new AbortController();
  running.set(id, controller);
  try {
    if (request.type === 'inspect') {
      scope.postMessage({ type: 'done', id, result: await inspectPdf(request.input, request.options) });
      return;
    }
    const result = await compressPdf(request.input, {
      ...request.options,
      signal: controller.signal,
      onProgress: (progress) => scope.postMessage({ type: 'progress', id, progress }),
    });
    // Transfer the bytes; a view of part of a buffer is copied out first.
    const whole = result.data.byteLength === result.data.buffer.byteLength;
    const data = whole ? result.data : result.data.slice();
    scope.postMessage({ type: 'done', id, result: { ...result, data } }, [data.buffer as ArrayBuffer]);
  } catch (e) {
    const code = e instanceof PdfSlimError ? e.code : undefined;
    scope.postMessage({ type: 'error', id, message: e instanceof Error ? e.message : String(e), code });
  } finally {
    running.delete(id);
  }
}

scope.onmessage = ({ data }) => {
  if (data.type === 'cancel') running.get(data.id)?.abort();
  else void handle(data);
};

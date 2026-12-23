import { describe, expect, it, vi } from 'vitest';
import { createCleaner } from '../src/client.js';
import { ScanError } from '../src/index.js';
import type { CleanRequest, CleanResponse } from '../src/protocol.js';
import { flat, textPage } from './pages.js';

// The worker file talks to `self`: give it one that hands the answers back to the test.
const scope = {
  onmessage: (_: { data: CleanRequest }) => {},
  postMessage: (_message: CleanResponse, _transfer: Transferable[]) => {},
};
vi.stubGlobal('self', scope);
await import('../src/worker.js');

/** A Worker that runs the real worker code in this thread. */
class FakeWorker extends EventTarget {
  terminated = false;
  requests: CleanRequest[] = [];
  /** Set to keep calls open. */
  silent = false;

  postMessage(message: CleanRequest, transfer: Transferable[]): void {
    const request = structuredClone(message, { transfer });
    this.requests.push(request);
    if (this.silent) return;
    setTimeout(() => {
      scope.postMessage = (response, moved) => {
        const data = structuredClone(response, { transfer: moved });
        this.dispatchEvent(new MessageEvent('message', { data }));
      };
      scope.onmessage({ data: request });
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

function setUp() {
  const workers: FakeWorker[] = [];
  const cleaner = createCleaner({
    worker: () => {
      workers.push(new FakeWorker());
      return workers.at(-1) as unknown as Worker;
    },
  });
  return { workers, cleaner };
}

describe('createCleaner', () => {
  it('starts the worker on first use and leaves the caller the picture', async () => {
    const { workers, cleaner } = setUp();
    expect(workers).toHaveLength(0);
    const page = textPage(200, 200);
    const result = await cleaner.clean(page, { look: 'bw' });
    expect(result.bitmap?.width).toBe(result.image.width);
    expect(page.data.length).toBe(200 * 200 * 4);
    await cleaner.clean(page);
    expect(workers).toHaveLength(1);
  });

  it('keeps the error code', async () => {
    const { cleaner } = setUp();
    const failed = cleaner.clean({ width: 2, height: 2, data: new Uint8ClampedArray(4) });
    await expect(failed).rejects.toBeInstanceOf(ScanError);
    await expect(cleaner.clean(flat(0, 0, 0))).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('rejects at once when aborted and drops the late answer', async () => {
    const { workers, cleaner } = setUp();
    const controller = new AbortController();
    const reason = new Error('changed my mind');
    const call = cleaner.clean(flat(10, 10, 255), { signal: controller.signal });
    controller.abort(reason);
    await expect(call).rejects.toBe(reason);
    await expect(cleaner.clean(flat(10, 10, 255))).resolves.toBeDefined();
    expect(workers[0].requests[0].options).not.toHaveProperty('signal');
    await expect(cleaner.clean(flat(1, 1, 0), { signal: controller.signal })).rejects.toBe(reason);
    expect(workers[0].requests).toHaveLength(2);
  });

  it('rejects open calls when the worker crashes and starts a new one', async () => {
    const { workers, cleaner } = setUp();
    await cleaner.clean(flat(1, 1, 0));
    workers[0].silent = true;
    const open = cleaner.clean(flat(1, 1, 0));
    workers[0].dispatchEvent(new Event('error'));
    await expect(open).rejects.toThrow('worker failed');
    expect(workers[0].terminated).toBe(true);
    await cleaner.clean(flat(1, 1, 0));
    expect(workers).toHaveLength(2);
  });

  it('stops the worker and rejects open calls on close', async () => {
    const worker = new FakeWorker();
    worker.silent = true;
    const cleaner = createCleaner({ worker: worker as unknown as Worker });
    const open = cleaner.clean(flat(1, 1, 0));
    cleaner.close();
    await expect(open).rejects.toThrow('closed');
    expect(worker.terminated).toBe(true);
    await expect(cleaner.clean(flat(1, 1, 0))).rejects.toThrow('closed');
  });
});

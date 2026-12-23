import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createCompressor } from '../src/client.js';
import { PdfSlimError } from '../src/errors.js';
import type { Request, Response } from '../src/protocol.js';
import { Builder, drawing, latin1, photo } from './helpers.js';

/** A Worker that runs the real worker module in this thread, passing messages as copies the way a browser does. */
class FakeWorker {
  static scope: { onmessage: ((e: { data: Request }) => void) | null; postMessage?: unknown };
  static current: FakeWorker;
  onmessage: ((e: { data: Response }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: Request[] = [];
  terminated = false;

  constructor() {
    FakeWorker.current = this;
  }
  postMessage(message: Request, transfer: Transferable[] = []): void {
    const data = structuredClone(message, { transfer: transfer as ArrayBuffer[] });
    this.sent.push(data);
    queueMicrotask(() => FakeWorker.scope.onmessage!({ data }));
  }
  terminate(): void {
    this.terminated = true;
  }
}

beforeAll(async () => {
  const scope = globalThis as unknown as Record<string, unknown>;
  scope.postMessage = (message: Response, transfer: Transferable[] = []) => {
    const target = FakeWorker.current;
    const data = structuredClone(message, { transfer: transfer as ArrayBuffer[] });
    queueMicrotask(() => !target.terminated && target.onmessage?.({ data }));
  };
  await import('../src/worker.js');
  FakeWorker.scope = scope as unknown as typeof FakeWorker.scope;
});

const factory = () => new FakeWorker() as unknown as Worker;

function input(): Uint8Array {
  const b = new Builder();
  const image = b.image(900, 900, photo(900, 900));
  return b.build([drawing(image, 216, 216)]);
}

describe('createCompressor', () => {
  let compressor = createCompressor({ worker: factory });
  afterEach(() => {
    compressor.close();
    compressor = createCompressor({ worker: factory });
  });

  it('compresses and inspects, with progress, and leaves the input to the caller', async () => {
    const bytes = input();
    const before = bytes.slice();
    const seen: number[] = [];
    const result = await compressor.compress(bytes, { onProgress: (p) => seen.push(p.fraction) });
    expect(bytes).toEqual(before);
    expect(result.changed).toBe(true);
    expect(seen.at(-1)).toBe(1);
    expect(await compressor.inspect(new Blob([bytes.slice()]))).toMatchObject({ pages: 1, images: 1 });
    expect((await compressor.compress(bytes.slice().buffer)).size).toBe(result.size);
  });

  it('keeps the code of an error', async () => {
    const error = await compressor.compress(latin1('nothing')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PdfSlimError);
    expect((error as PdfSlimError).code).toBe('not-a-pdf');
  });

  it('rejects at once when aborted and tells the worker', async () => {
    const controller = new AbortController();
    const running = compressor.compress(input(), { signal: controller.signal });
    const reason = new Error('enough');
    controller.abort(reason);
    await expect(running).rejects.toBe(reason);
    expect(FakeWorker.current.sent.at(-1)).toMatchObject({ type: 'cancel' });
    await expect(compressor.compress(input(), { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });

  it('rejects open calls on close', async () => {
    const running = compressor.compress(input());
    const worker = FakeWorker.current;
    compressor.close();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminated).toBe(true);
  });

  it('rejects open calls when the worker crashes and starts a new one for the next', async () => {
    const running = compressor.compress(input());
    const crashed = FakeWorker.current;
    crashed.onerror!();
    await expect(running).rejects.toBeInstanceOf(PdfSlimError);
    expect(crashed.terminated).toBe(true);
    await expect(compressor.inspect(input())).resolves.toMatchObject({ pages: 1 });
    expect(FakeWorker.current).not.toBe(crashed);
  });

  it('cannot restart a worker that was handed in', async () => {
    const own = createCompressor({ worker: factory() });
    own.close();
    await own.inspect(input()).catch(() => undefined);
    const again = createCompressor({ worker: factory() });
    const running = again.inspect(input());
    FakeWorker.current.onerror!();
    await expect(running).rejects.toBeInstanceOf(PdfSlimError);
    await expect(again.inspect(input())).rejects.toThrow(/passed in/);
  });
});

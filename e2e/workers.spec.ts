import { compressPdf } from '@finsour/pdfslim';
import { cleanScan } from 'scanclean';
import { expect, HARNESS, test } from './fixtures';
import { colorPdf, page as photo } from './inputs';
import { sha256 } from './outputs';

test.beforeEach(async ({ page }) => {
  await page.goto(HARNESS);
});

test('the compressor works in a worker, reports progress and gives the same bytes', async ({ page }) => {
  const expected = await sha256((await compressPdf(colorPdf())).data);
  const started = page.waitForEvent('worker');
  const got = await page.evaluate(async () => {
    const { createCompressor, inputs, sha256 } = window.harness;
    const compressor = createCompressor();
    const input = inputs.colorPdf();
    const fractions: number[] = [];
    const result = await compressor.compress(input, { onProgress: ({ fraction }) => fractions.push(fraction) });
    const facts = await compressor.inspect(input);
    compressor.close();
    return { hash: await sha256(result.data), fractions, facts, inputLength: input.length };
  });
  await started;
  expect(got.hash).toBe(expected);
  expect(got.fractions.length).toBeGreaterThan(2);
  expect(got.fractions).toEqual([...got.fractions].sort((a, b) => a - b));
  expect(got.fractions.at(-1)).toBe(1);
  expect(got.facts).toEqual({ pages: 1, images: 1, encrypted: false, signed: false });
  // The caller keeps its input.
  expect(got.inputLength).toBeGreaterThan(0);
});

test('the compressor can be cancelled, used again and closed', async ({ page }) => {
  const got = await page.evaluate(async () => {
    const { createCompressor, inputs } = window.harness;
    const compressor = createCompressor();
    const input = inputs.colorPdf();
    const name = (promise: Promise<unknown>) =>
      promise.then(
        () => 'resolved',
        (error: Error) => error.name,
      );
    const controller = new AbortController();
    const cancelled = await name(
      compressor.compress(input, { signal: controller.signal, onProgress: () => controller.abort() }),
    );
    const again = (await compressor.compress(input)).changed;
    const open = name(compressor.compress(input));
    compressor.close();
    return { cancelled, again, closed: await open };
  });
  expect(got).toEqual({ cancelled: 'AbortError', again: true, closed: 'AbortError' });
});

test('the cleaner works in a worker, can be cancelled and closed', async ({ page }) => {
  const expected = await sha256(cleanScan(photo(900, 1200)).image.data);
  const started = page.waitForEvent('worker');
  const got = await page.evaluate(async () => {
    const { createCleaner, inputs, sha256 } = window.harness;
    const cleaner = createCleaner();
    const input = inputs.page(900, 1200);
    const message = (promise: Promise<unknown>) =>
      promise.then(
        () => 'resolved',
        (error: Error) => error.message,
      );
    const hash = await sha256((await cleaner.clean(input)).image.data);
    const controller = new AbortController();
    const waiting = cleaner.clean(input, { signal: controller.signal }).then(
      () => 'resolved',
      (error: Error) => error.name,
    );
    controller.abort();
    const cancelled = await waiting;
    const open = message(cleaner.clean(input));
    cleaner.close();
    return { hash, cancelled, open: await open, after: await message(cleaner.clean(input)), kept: input.data.length };
  });
  await started;
  expect(got).toEqual({
    hash: expected,
    cancelled: 'AbortError',
    open: 'The cleaner was closed.',
    after: 'This cleaner is closed. Create a new one.',
    kept: 900 * 1200 * 4,
  });
});

test('a JPEG with EXIF orientation 6 comes out the right way up', async ({ page }) => {
  const got = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 80;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, 160, 80);
    context.fillStyle = '#000';
    context.fillRect(0, 0, 80, 80);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/jpeg', 0.95));
    const jpeg = new Uint8Array(await blob.arrayBuffer());
    // An APP1 segment: "Exif", a big-endian TIFF header and one entry, Orientation (0x0112) = 6.
    // prettier-ignore
    const exif = [
      0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
      0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
    ];
    // One part, as in a file: Firefox does not recognise a picture whose first blob part has only two bytes.
    const turned = new Blob([new Uint8Array([...jpeg.slice(0, 2), ...exif, ...jpeg.slice(2)])], { type: 'image/jpeg' });
    const cleaner = window.harness.createCleaner();
    const { image } = await cleaner.clean(turned, { light: false, straighten: false });
    cleaner.close();
    const at = (x: number, y: number) => image.data[(y * image.width + x) * 4];
    return { size: [image.width, image.height], top: at(40, 40), bottom: at(40, 120) };
  });
  // Turned 90 degrees clockwise, the black left half is the top half.
  expect(got.size).toEqual([80, 160]);
  expect(got.top).toBeLessThan(60);
  expect(got.bottom).toBeGreaterThan(200);
});

test('a 12 megapixel picture works in the worker', async ({ page }) => {
  const got = await page.evaluate(async () => {
    const { createCleaner, inputs, jbig2 } = window.harness;
    const cleaner = createCleaner();
    const { image, bitmap } = await cleaner.clean(inputs.page(3000, 4000), { look: 'bw' });
    cleaner.close();
    return { pixels: image.width * image.height, encoded: jbig2.encodeJbig2(bitmap!).length };
  });
  // Straightening makes the picture a little larger.
  expect(got.pixels).toBeGreaterThanOrEqual(12_000_000);
  expect(got.encoded).toBeGreaterThan(100);
});

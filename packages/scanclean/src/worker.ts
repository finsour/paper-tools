// The ready worker: decodes pictures where needed and runs cleanScan.
import { cleanScan } from './clean.js';
import { ScanError } from './errors.js';
import type { CleanRequest, CleanResponse, WorkerImage } from './protocol.js';
import { checkSize } from './raster.js';
import type { Raster } from './types.js';

const scope = self as unknown as {
  onmessage: (event: MessageEvent<CleanRequest>) => void;
  postMessage(message: CleanResponse, transfer: Transferable[]): void;
};

function readPixels(bitmap: ImageBitmap): Raster {
  const { width, height } = bitmap;
  checkSize(width, height);
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  // Transparent parts of a picture count as white paper.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(bitmap, 0, 0);
  return context.getImageData(0, 0, width, height);
}

async function toRaster(image: WorkerImage): Promise<Raster> {
  if ('data' in image) return image;
  const bitmap =
    image instanceof Blob
      ? await createImageBitmap(image, { imageOrientation: 'from-image' }).catch(() => {
          throw new ScanError('invalid-input', 'This file is not a picture that the browser can read.');
        })
      : image;
  try {
    return readPixels(bitmap);
  } finally {
    bitmap.close();
  }
}

async function handle({ id, image, options }: CleanRequest): Promise<void> {
  try {
    const result = cleanScan(await toRaster(image), options);
    const transfer = [result.image.data.buffer, ...(result.bitmap ? [result.bitmap.data.buffer] : [])];
    scope.postMessage({ id, result }, transfer as ArrayBuffer[]);
  } catch (error) {
    const { name, message } = error instanceof Error ? error : new Error(String(error));
    const code = error instanceof ScanError ? error.code : undefined;
    scope.postMessage({ id, error: { name, message, code } }, []);
  }
}

scope.onmessage = (event) => void handle(event.data);

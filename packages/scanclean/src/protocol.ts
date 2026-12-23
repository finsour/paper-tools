// The messages between the client and the worker.
import type { ScanErrorCode } from './errors.js';
import type { CleanOptions, CleanResult, Raster } from './types.js';

export type WorkerImage = Raster | ImageBitmap | Blob;

export interface CleanRequest {
  id: number;
  image: WorkerImage;
  options: Omit<CleanOptions, 'signal'>;
}

export type CleanResponse =
  { id: number; result: CleanResult } | { id: number; error: { name: string; message: string; code?: ScanErrorCode } };

// The messages between client.ts and worker.ts.
import type { PdfSlimErrorCode } from './errors.js';
import type { CompressOptions, CompressResult, InspectOptions, PdfFacts, PdfInput, Progress } from './types.js';

export type Request =
  | { type: 'compress'; id: number; input: PdfInput; options: Omit<CompressOptions, 'signal' | 'onProgress'> }
  | { type: 'inspect'; id: number; input: PdfInput; options: InspectOptions }
  | { type: 'cancel'; id: number };

export type Response =
  | { type: 'progress'; id: number; progress: Progress }
  | { type: 'done'; id: number; result: CompressResult | PdfFacts }
  | { type: 'error'; id: number; message: string; code?: PdfSlimErrorCode };

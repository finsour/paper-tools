export type PdfInput = Uint8Array | ArrayBuffer | Blob;

export type Level = 'lossless' | 'balanced' | 'strong';

export interface ImageOptions {
  /** Pictures drawn above this resolution (pixels per inch at their largest placement) are made smaller. */
  maxPpi?: number;
  /** The resolution they are made smaller to. */
  targetPpi?: number;
  /** JPEG quality, 0 to 1. */
  quality?: number;
}

/** Safety limits for files from strangers. Reaching one fails with the code 'limit'. */
export interface Limits {
  /** Largest input file in bytes. */
  maxFileBytes: number;
  /** Largest decoded stream in bytes, and the largest decoded to encoded ratio once past 1 MB. */
  maxDecodedBytes: number;
  maxDecodeRatio: number;
  /** Largest picture, as width x height x components. Larger ones are left as they are. */
  maxImageSamples: number;
  /** Bytes of parsed objects kept in the cache. */
  objectCacheBytes: number;
  /** Nesting of arrays and dictionaries inside one object. */
  maxObjectDepth: number;
  /** Entries (array elements and dictionary pairs) one indirect object may hold. */
  maxObjectEntries: number;
  /** A damaged object with more entries than this is read as null. */
  maxDamagedEntries: number;
  /** Highest object number. */
  maxObjects: number;
  maxPageTreeDepth: number;
  /** Form XObjects drawn inside form XObjects. */
  maxFormDepth: number;
  /** Content stream operators read per page. */
  maxOpsPerPage: number;
}

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({
  maxFileBytes: 1024 * 1024 * 1024,
  maxDecodedBytes: 256 * 1024 * 1024,
  maxDecodeRatio: 1000,
  maxImageSamples: 120_000_000,
  objectCacheBytes: 32 * 1024 * 1024,
  maxObjectDepth: 256,
  maxObjectEntries: 2_000_000,
  maxDamagedEntries: 5_000,
  maxObjects: 5_000_000,
  maxPageTreeDepth: 64,
  maxFormDepth: 12,
  maxOpsPerPage: 2_000_000,
});

export interface Progress {
  /** 0 to 1, never goes back. */
  fraction: number;
  step: 'reading' | 'images' | 'writing';
}

export interface CompressOptions {
  /** Default 'balanced'. */
  level?: Level;
  /** Try stronger settings until the file is at most this large. */
  targetBytes?: number;
  /** Overrides of the level's picture settings. */
  images?: ImageOptions;
  /** Opens an encrypted file. The result stays encrypted. */
  password?: string;
  /** What to do with a signed file. Any change breaks a signature, so the default is 'refuse'. */
  signed?: 'refuse' | 'allow';
  limits?: Partial<Limits>;
  signal?: AbortSignal;
  onProgress?: (progress: Progress) => void;
}

export type SkipReason =
  | 'already-small'
  | 'low-resolution'
  | 'unsupported-filter'
  | 'unsupported-color'
  | 'unknown-size'
  | 'not-smaller'
  | 'inline'
  | 'unreadable'
  | 'too-large'
  | 'mask';

export interface CompressReport {
  images: { found: number; changed: number; skipped: { reason: SkipReason; count: number }[] };
  /** The input was damaged and had to be repaired while reading. */
  repaired: boolean;
}

export interface CompressResult {
  /** Never larger than the input: when nothing got smaller it holds the input's bytes. */
  data: Uint8Array;
  originalSize: number;
  size: number;
  changed: boolean;
  /** Only with targetBytes. */
  reachedTarget?: boolean;
  report: CompressReport;
}

export interface PdfFacts {
  pages: number;
  /** Pictures the pages draw, including inline ones. */
  images: number;
  encrypted: boolean;
  signed: boolean;
}

export interface InspectOptions {
  password?: string;
  limits?: Partial<Limits>;
}

// What the decoder and the encoder share.

/** A JPEG this decoder refuses or cannot read; the message says why. */
export class JpegError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JpegError';
  }
}

export interface DecodedJpeg {
  width: number;
  height: number;
  /** 1 (gray), 3 (RGB) or 4 (CMYK, as stored: Adobe applications write it inverted, which a PDF's /Decode undoes). */
  components: 1 | 3 | 4;
  /** Interleaved samples, `components` bytes per pixel, rows top to bottom. */
  samples: Uint8Array;
  /** The colour transform that was applied (0 none, 1 YCbCr to RGB or YCCK to CMYK). */
  transform: 0 | 1;
  progressive: boolean;
}

/** Zigzag position k (0..63) to natural (row-major) index in the 8x8 block (T.81 Figure A.6). */
export const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47,
  55, 62, 63,
]);

export interface Huffman {
  /** 9-bit lookahead: (length << 8) | value, 0 when the code is longer. */
  fast: Uint16Array;
  maxcode: Int32Array; // by length 1..16, -1 when no code of that length
  valptr: Int32Array;
  mincode: Int32Array;
  values: Uint8Array;
}

export interface Component {
  id: number;
  h: number;
  v: number;
  tq: number;
  /** Size of the component in samples (A.1.1). */
  w: number;
  ht: number;
  /** Blocks per line and per column as stored (whole MCUs). */
  bw: number;
  bh: number;
  /** Coefficients in zigzag order, 64 per block (progressive images, and sequential ones until the inverse DCT runs). */
  coef: Int16Array;
  /** Zigzag position of the last coefficient of each block that may not be zero (63 in progressive images). */
  last: Uint8Array;
  pred: number;
  dc?: Huffman;
  ac?: Huffman;
}

export interface Frame {
  progressive: boolean;
  width: number;
  height: number;
  hmax: number;
  vmax: number;
  mcusX: number;
  mcusY: number;
  comps: Component[];
}

// The public data shapes. They are plain objects, so they cross a worker boundary unchanged.

/** RGBA pixels, row by row from the top left. An `ImageData` fits. */
export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** 1 bit per pixel, most significant bit first, rows padded to whole bytes, 1 = black, padding bits 0. */
export interface Bitmap {
  width: number;
  height: number;
  data: Uint8Array;
}

export type Look = 'color' | 'gray' | 'bw';

export interface BwOptions {
  /** Side of the square around each pixel that its threshold is taken from, in pixels. Default: by picture size. */
  window?: number;
  /** Sauvola's k. Higher keeps less faint ink and less noise. Default 0.34. */
  k?: number;
  /** Black dots of fewer pixels than this are removed; 0 keeps all. Default: by picture size. */
  speck?: number;
}

export interface CleanOptions {
  /** Default 'color'. */
  look?: Look;
  /** Even out shadows and coloured light. Default true. */
  light?: boolean;
  /**
   * `true` (default) measures the slant of the text lines and takes it out, a number is the slant to take out in
   * degrees (as `measureSlant` returns it), `false` leaves the picture as it is.
   */
  straighten?: boolean | number;
  /** Settings for look 'bw'. */
  bw?: BwOptions;
  signal?: AbortSignal;
}

export interface CleanResult {
  image: Raster;
  /** Only with look 'bw': the same picture with 1 bit per pixel. */
  bitmap?: Bitmap;
  /** The slant that was taken out, in degrees; 0 when the picture was not turned. */
  angle: number;
  /** Whether shadows or coloured light were evened out. */
  lightChanged: boolean;
}

export interface InkOptions {
  /** Pixels darker than this (0..255, after the light is evened out) are ink. Default: measured. */
  threshold?: number;
  /** Margin kept around the ink, as a share of its longer side. Default 0.04. */
  margin?: number;
  /** Default 'original': the pen's or stamp's own colour. */
  ink?: 'original' | 'black' | 'blue';
}

// cleanScan: the whole way from a photo of a page to a scan.
import { binarize, bitmapToRaster } from './bitmap.js';
import { ScanError } from './errors.js';
import { lightColor, lightGray, measureLighting } from './light.js';
import { colorLook, grayLook } from './looks.js';
import { checkRaster, grayToRaster, lumaOf } from './raster.js';
import { rotate, rotatePixels, slantOfGray } from './slant.js';
import type { CleanOptions, CleanResult, Raster } from './types.js';

/** A measured slant below this is not worth the blur of turning the picture. */
const MIN_SLANT = 0.1;

function slantToRemove(straighten: boolean | number, gray: () => Uint8Array, image: Raster): number {
  if (typeof straighten === 'number') {
    if (!Number.isFinite(straighten)) throw new ScanError('invalid-input', `The angle must be a number.`);
    return straighten;
  }
  if (!straighten) return 0;
  const measured = slantOfGray(gray(), image.width, image.height);
  return Math.abs(measured) >= MIN_SLANT ? measured : 0;
}

/**
 * Cleans a photo of a page that is already cropped to the page: evens out the light, sets the tones of the chosen
 * look, straightens, and for 'bw' applies the threshold.
 */
export function cleanScan(image: Raster, options: CleanOptions = {}): CleanResult {
  const { look = 'color', light = true, straighten = true, signal } = options;
  checkRaster(image);
  if (look !== 'color' && look !== 'gray' && look !== 'bw') {
    throw new ScanError('invalid-input', `Unknown look "${look}": use 'color', 'gray' or 'bw'.`);
  }
  signal?.throwIfAborted();
  const lighting = light ? measureLighting(image) : undefined;
  const lightChanged = lighting !== undefined;

  // Tones are set before turning, so that the white corners of a turned page do not count as paper.
  if (look === 'color') {
    const toned = colorLook(lighting ? lightColor(image, lighting) : image);
    signal?.throwIfAborted();
    const angle = slantToRemove(straighten, () => lumaOf(toned), toned);
    signal?.throwIfAborted();
    return { image: rotate(toned, -angle), angle, lightChanged };
  }

  const luma = lumaOf(image);
  const toned = grayLook(lighting ? lightGray(luma, image, lighting) : luma);
  signal?.throwIfAborted();
  const angle = slantToRemove(straighten, () => toned, image);
  signal?.throwIfAborted();
  const { data, width, height } = angle
    ? rotatePixels(toned, image.width, image.height, 1, -angle)
    : { data: toned, width: image.width, height: image.height };
  if (look === 'gray') return { image: grayToRaster(data, width, height), angle, lightChanged };
  const bitmap = binarize(data, width, height, options.bw);
  return { image: bitmapToRaster(bitmap), bitmap, angle, lightChanged };
}

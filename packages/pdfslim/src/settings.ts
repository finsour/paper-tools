// The three levels, and the ladder of stronger settings for a target size.
import { PdfSlimError } from './errors.js';
import type { Setting } from './images/replace.js';
import type { RecompressMode } from './pdf/writer/recompress.js';
import type { ImageOptions, Level } from './types.js';

export interface Step {
  images: Setting;
  recompress: RecompressMode;
}

const pictures = (maxPpi: number, targetPpi: number, quality: number, requality = false): Setting => ({
  lossy: true,
  maxPpi,
  targetPpi,
  quality,
  requality,
});

const LEVELS: Record<Level, Step> = {
  lossless: {
    images: { lossy: false, maxPpi: Infinity, targetPpi: Infinity, quality: 1, requality: false },
    recompress: 'flate',
  },
  balanced: { images: pictures(225, 150, 0.65), recompress: 'flate' },
  strong: { images: pictures(150, 100, 0.6), recompress: 'max' },
};

/** From gentle to hard: the levels, then stronger settings that only a target size reaches. */
const LADDER: Step[] = [
  LEVELS.lossless,
  LEVELS.balanced,
  LEVELS.strong,
  { images: pictures(120, 96, 0.5, true), recompress: 'max' },
  { images: pictures(96, 72, 0.4, true), recompress: 'max' },
  { images: pictures(72, 60, 0.3, true), recompress: 'max' },
  { images: pictures(60, 50, 0.22, true), recompress: 'max' },
];

/** Applies the caller's overrides. They do not turn lossless work into lossy work. */
function override(step: Step, options: ImageOptions, firm: boolean): Step {
  if (!step.images.lossy) return step;
  const own = step.images;
  const quality = options.quality === undefined ? undefined : Math.min(1, Math.max(0.01, options.quality));
  // Later rungs may only be stronger than what the caller asked for.
  const pick = (value: number | undefined, rung: number) =>
    value === undefined ? rung : firm ? value : Math.min(value, rung);
  return {
    ...step,
    images: {
      ...own,
      maxPpi: pick(options.maxPpi, own.maxPpi),
      targetPpi: pick(options.targetPpi, own.targetPpi),
      quality: pick(quality, own.quality),
      requality: own.requality || quality !== undefined,
    },
  };
}

/** The level's own setting first, then every stronger one. */
export function ladder(level: Level, options: ImageOptions = {}): Step[] {
  if (!(level in LEVELS)) throw new PdfSlimError('unsupported', `There is no level called ${String(level)}.`);
  const from = LADDER.indexOf(LEVELS[level]);
  return LADDER.slice(from).map((step, i) => override(step, options, i === 0));
}

/** How large a setting leaves pictures, relative to the balanced level. Only used to guess which rung to try next. */
export function weight(step: Step): number {
  if (!step.images.lossy) return 3;
  return (step.images.targetPpi / 150) ** 1.6 * (step.images.quality / 0.65) ** 0.7;
}

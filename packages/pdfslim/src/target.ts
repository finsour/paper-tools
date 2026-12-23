// Finds the gentlest rung of a ladder whose output fits, trying as few as it can.
import { weight, type Step } from './settings.js';

export interface Attempt<T> {
  size: number;
  /** The part of the size that pictures make up. */
  imageBytes: number;
  value: T;
}

/** The first rung past `after` and before `before` that is expected to fit, judged by the nearest attempt made. */
function guess<T>(
  steps: Step[],
  tried: Map<number, Attempt<T>>,
  after: number,
  before: number,
  target: number,
): number {
  for (let i = after + 1; i < before; i++) {
    const near = [...tried.keys()].reduce((a, b) => (Math.abs(b - i) < Math.abs(a - i) ? b : a));
    const { size, imageBytes } = tried.get(near)!;
    const expected = size - imageBytes + (imageBytes * weight(steps[i])) / weight(steps[near]);
    if (expected <= target) return i;
  }
  // Nothing is expected to fit: the end of the range decides it.
  return before - 1;
}

/** The gentlest attempt that fits `target`, or the smallest one made. */
export async function fit<T>(
  steps: Step[],
  target: number,
  attempt: (step: Step) => Promise<Attempt<T>>,
): Promise<{ result: Attempt<T>; reached: boolean }> {
  const tried = new Map<number, Attempt<T>>();
  let tooLarge = -1;
  let fits = steps.length;
  let next = 0;
  while (fits - tooLarge > 1) {
    const result = await attempt(steps[next]);
    tried.set(next, result);
    if (result.size <= target) fits = next;
    else tooLarge = next;
    if (fits - tooLarge > 1) next = guess(steps, tried, tooLarge, fits, target);
  }
  if (fits < steps.length) return { result: tried.get(fits)!, reached: true };
  return { result: [...tried.values()].reduce((a, b) => (b.size < a.size ? b : a)), reached: false };
}

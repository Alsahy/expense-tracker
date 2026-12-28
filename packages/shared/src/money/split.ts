import { AppError } from '../errors';
import { assertSafeMinor, sumMinor, type Minor } from './minor';

/**
 * US-03 "the last part completes the remainder": given the total and the parts the
 * user already typed, return what is left for the last part (always > 0).
 */
export function remainderFor(totalMinor: Minor, filledParts: readonly Minor[]): Minor {
  assertSafeMinor(totalMinor);
  const rest = totalMinor - sumMinor(filledParts);
  if (rest <= 0) {
    throw new AppError('split_total_mismatch', { message: `parts already cover ${totalMinor - rest} of ${totalMinor}` });
  }
  return rest;
}

/** Split a total into `n` parts that add up exactly (the first parts get the extra unit). */
export function splitEvenly(totalMinor: Minor, n: number): Minor[] {
  assertSafeMinor(totalMinor);
  if (!Number.isInteger(n) || n < 2 || n > 20) throw new AppError('split_parts_invalid', { message: `n=${n}` });
  if (totalMinor < n) throw new AppError('split_total_mismatch', { message: 'total smaller than the number of parts' });
  const base = Math.floor(totalMinor / n);
  const extra = totalMinor - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0));
}

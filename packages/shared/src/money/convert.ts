import { AppError } from '../errors';
import { D, RATE_SCALE, type DecimalInput } from './decimal';
import { assertSafeMinor, type Minor } from './minor';

/**
 * Rates are stored as numeric(20,10). The database rounds a looked-up rate to 10
 * decimals before using it; do the same here so previews equal what is stored.
 */
export function normalizeRate(rate: DecimalInput): string {
  let r;
  try { r = new D(rate); } catch (cause) { throw new AppError('validation', { message: `bad rate: ${String(rate)}`, cause }); }
  if (!r.isFinite() || r.lte(0)) throw new AppError('validation', { message: `rate must be > 0: ${String(rate)}` });
  return r.toDecimalPlaces(RATE_SCALE, D.ROUND_HALF_UP).toFixed();
}

/**
 * Same formula as the SQL function public.convert_minor():
 *   round( amount * rate * 10^toDigits / 10^fromDigits )   (half-up, ONE rounding step)
 * `rate` = units of the target currency per 1 unit of the source currency.
 */
export function convertMinor(
  amountMinor: Minor,
  rate: DecimalInput,
  fromDigits: number,
  toDigits: number,
): Minor {
  assertSafeMinor(amountMinor);
  const out = new D(amountMinor)
    .mul(new D(normalizeRate(rate)))
    .mul(new D(10).pow(toDigits))
    .div(new D(10).pow(fromDigits))
    .toDecimalPlaces(0, D.ROUND_HALF_UP)
    .toNumber();
  assertSafeMinor(out, 'converted amount');
  return out;
}

/** 1 / rate, rounded to the stored precision (what the database does for inverse pairs). */
export function invertRate(rate: DecimalInput): string {
  const r = new D(normalizeRate(rate));
  return new D(1).div(r).toDecimalPlaces(RATE_SCALE, D.ROUND_HALF_UP).toFixed();
}

/** Rate A->C from A->B and B->C. */
export function crossRate(aToB: DecimalInput, bToC: DecimalInput): string {
  return new D(normalizeRate(aToB)).mul(new D(normalizeRate(bToC))).toDecimalPlaces(RATE_SCALE, D.ROUND_HALF_UP).toFixed();
}

/** Effective rate of an actual exchange: received / given, adjusted for minor-unit digits. */
export function effectiveRate(
  givenMinor: Minor, givenDigits: number,
  receivedMinor: Minor, receivedDigits: number,
): string {
  assertSafeMinor(givenMinor); assertSafeMinor(receivedMinor);
  if (givenMinor <= 0) throw new AppError('invalid_amount', { message: 'given amount must be > 0' });
  const given = new D(givenMinor).div(new D(10).pow(givenDigits));
  const received = new D(receivedMinor).div(new D(10).pow(receivedDigits));
  return received.div(given).toDecimalPlaces(RATE_SCALE, D.ROUND_HALF_UP).toFixed();
}

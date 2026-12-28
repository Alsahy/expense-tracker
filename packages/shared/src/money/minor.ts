import { AppError } from '../errors';
import { D, type DecimalInput } from './decimal';

/** All amounts cross the API as integers in the minor unit of their currency. */
export type Minor = number;

export function assertSafeMinor(n: unknown, what = 'amount'): asserts n is Minor {
  if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
    throw new AppError('amount_too_large', { message: `${what} is not a safe integer: ${String(n)}` });
  }
}

/** Convert a database/JSON value (number | numeric string) to a safe integer. */
export function parseMinor(value: unknown, what = 'amount'): Minor {
  const n = typeof value === 'string' ? Number(value) : value;
  assertSafeMinor(n, what);
  return n;
}

export interface ToMinorOptions {
  /** 'strict' (default) rejects extra decimals, 'round' rounds half-up. */
  mode?: 'strict' | 'round';
}

/**
 * Human amount (e.g. "12.50" EGP, "1.500" KWD, "1000" JPY) -> minor units.
 * Never goes through binary floating point arithmetic.
 */
export function toMinor(value: DecimalInput, digits: number, opts: ToMinorOptions = {}): Minor {
  assertDigits(digits);
  let d;
  try {
    d = new D(value);
  } catch (cause) {
    throw new AppError('invalid_amount', { message: String(value), cause });
  }
  if (!d.isFinite()) throw new AppError('invalid_amount', { message: String(value) });

  const scaled = d.mul(new D(10).pow(digits));
  if (!scaled.isInteger()) {
    if ((opts.mode ?? 'strict') === 'strict') {
      throw new AppError('amount_too_precise', { message: `${String(value)} has more than ${digits} decimals` });
    }
  }
  const n = scaled.toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber();
  assertSafeMinor(n);
  return n;
}

/** minor units -> exact decimal string with fixed decimals ("12.50"). */
export function fromMinor(minor: Minor, digits: number): string {
  assertDigits(digits);
  assertSafeMinor(minor);
  return new D(minor).div(new D(10).pow(digits)).toFixed(digits);
}

function assertDigits(digits: number): void {
  if (!Number.isInteger(digits) || digits < 0 || digits > 6) {
    throw new AppError('invalid_amount', { message: `bad minor_unit_digits: ${digits}` });
  }
}

/** Exact integer sum (throws if the result leaves the safe integer range). */
export function sumMinor(values: readonly Minor[]): Minor {
  let total = 0n;
  for (const v of values) {
    assertSafeMinor(v);
    total += BigInt(v);
  }
  const n = Number(total);
  assertSafeMinor(n, 'sum');
  return n;
}

// ---------------------------------------------------------------- user input --

const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
const EXT_ARABIC_INDIC = '۰۱۲۳۴۵۶۷۸۹';

/**
 * Normalise what a user types in an amount field:
 *  - Arabic-Indic / Persian digits -> 0-9
 *  - "٫" (Arabic decimal) -> "."   and   "٬" / spaces / NBSP / bidi marks removed
 *  - "," : thousands separator when followed by exactly 3 digits and there is no "." ("1,500");
 *          otherwise the decimal separator ("12,5").  If both appear, the LAST one is the decimal.
 */
export function normalizeAmountInput(text: string): string {
  let s = text.trim()
    .replace(/[‎‏؜‪-‮  \s]/g, '')
    .replace(/[٠-٩]/g, (c) => String(ARABIC_INDIC.indexOf(c)))
    .replace(/[۰-۹]/g, (c) => String(EXT_ARABIC_INDIC.indexOf(c)))
    .replace(/٬/g, '')
    .replace(/٫/g, '.');

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');   // 1.234,50
    else s = s.replace(/,/g, '');                                          // 1,234.50
  } else if (lastComma >= 0) {
    const after = s.length - lastComma - 1;
    const commaCount = (s.match(/,/g) ?? []).length;
    s = after === 3 || commaCount > 1 ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  return s;
}

/** Parse a typed amount into minor units (strict: rejects too many decimals). */
export function parseAmountInput(text: string, digits: number): Minor {
  const s = normalizeAmountInput(text);
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(s)) throw new AppError('invalid_amount', { message: text });
  return toMinor(s, digits);
}

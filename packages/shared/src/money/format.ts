import { AppError } from '../errors';
import { D } from './decimal';
import { assertSafeMinor, fromMinor, type Minor } from './minor';
import type { CurrencyMeta } from './currency';

export type DigitStyle = 'arab' | 'latn';

export interface FormatMoneyOptions {
  /** 'arab' = ١٬٢٥٠٫٠٠ (default, ar-EG);  'latn' = 1,250.00 (latin digits and separators) */
  digits?: DigitStyle;
  /** show the currency symbol (default true) */
  symbol?: boolean;
  /** show a + sign for positive amounts (balances / deltas) */
  signed?: boolean;
  /** hide the decimals when the amount is whole (default false: always fixed decimals) */
  trimZeros?: boolean;
}

const BIDI_MARKS = /[‎‏؜]/g;

function numberFormat(digits: number, style: DigitStyle, fixed: boolean): Intl.NumberFormat {
  const locale = style === 'arab' ? 'ar-EG' : 'ar-EG-u-nu-latn';
  return new Intl.NumberFormat(locale, {
    useGrouping: true,
    minimumFractionDigits: fixed ? digits : 0,
    maximumFractionDigits: digits,
  });
}

/**
 * Format minor units for display, e.g. 1250 EGP -> "١٬٢٥٠٫٠٠ ج.م" (digits: 'arab')
 * The exact decimal string goes to Intl (no float rounding), the symbol comes from the
 * currencies table so it matches the rest of the app.
 */
export function formatMoney(minor: Minor, currency: CurrencyMeta, opts: FormatMoneyOptions = {}): string {
  assertSafeMinor(minor);
  const style = opts.digits ?? 'arab';
  const exact = fromMinor(Math.abs(minor), currency.minorUnitDigits);
  const trim = opts.trimZeros === true && new D(exact).isInteger();
  const fmt = numberFormat(currency.minorUnitDigits, style, !trim);
  // Intl.NumberFormat accepts exact decimal strings (ES2023 NumberFormat v3)
  let body = fmt.format(exact as unknown as number).replace(BIDI_MARKS, '');
  if (minor < 0) body = `-${body}`;
  else if (opts.signed && minor > 0) body = `+${body}`;
  return opts.symbol === false ? body : `${body} ${currency.symbol}`;
}

/** Plain editable string for an input field: "12.50", never grouped, always latin digits. */
export function formatAmountPlain(minor: Minor, digits: number): string {
  return fromMinor(minor, digits);
}

/** Format an exchange rate for display (up to 6 significant decimals, trailing zeros removed). */
export function formatRate(rate: string | number, style: DigitStyle = 'arab'): string {
  let r;
  try { r = new D(rate); } catch (cause) { throw new AppError('validation', { message: `bad rate: ${String(rate)}`, cause }); }
  const shown = r.toDecimalPlaces(r.gte(1) ? 4 : 8, D.ROUND_HALF_UP).toFixed();
  const locale = style === 'arab' ? 'ar-EG' : 'ar-EG-u-nu-latn';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 10, useGrouping: false })
    .format(shown as unknown as number)
    .replace(BIDI_MARKS, '');
}

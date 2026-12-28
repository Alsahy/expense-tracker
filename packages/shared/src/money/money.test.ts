import { describe, expect, it } from 'vitest';
import {
  AppError, CurrencyRegistry, SEED_CURRENCIES, convertMinor, crossRate, effectiveRate, formatAmountPlain,
  formatMoney, formatRate, fromMinor, invertRate, normalizeAmountInput, normalizeRate, parseAmountInput,
  parseMinor, remainderFor, splitEvenly, sumMinor, toMinor,
} from '../index';

const reg = new CurrencyRegistry();
const egp = reg.get('EGP'), kwd = reg.get('KWD'), jpy = reg.get('JPY');
const strip = (s: string) => s.replace(/[‎‏؜]/g, '');

describe('currency registry', () => {
  it('knows the seeded currencies and their minor-unit digits', () => {
    expect(reg.digits('EGP')).toBe(2);
    expect(reg.digits('KWD')).toBe(3);
    expect(reg.digits('JPY')).toBe(0);
    expect(reg.active().map((c) => c.code)).not.toContain('JPY');
    expect(reg.all()).toHaveLength(SEED_CURRENCIES.length);
  });
  it('throws a typed error for an unknown currency', () => {
    expect(() => reg.get('XXX')).toThrowError(AppError);
    try { reg.get('XXX'); } catch (e) { expect((e as AppError).code).toBe('unknown_currency'); }
  });
});

describe('toMinor / fromMinor (no floating point)', () => {
  it.each([
    ['12.50', 2, 1250], ['0.07', 2, 7], ['1.500', 3, 1500], ['1000', 0, 1000],
    [12.5, 2, 1250], ['0.1', 2, 10], ['19.99', 2, 1999], ['.5', 2, 50],
  ])('toMinor(%s, %i) = %i', (v, digits, expected) => {
    expect(toMinor(v, digits)).toBe(expected);
  });

  it('is exact where binary floats are not (0.1+0.2, 1.005, 4.35*100)', () => {
    expect(toMinor('0.3', 2)).toBe(30);
    expect(toMinor('1.005', 3)).toBe(1005);
    expect(toMinor('4.35', 2)).toBe(435);          // 4.35 * 100 === 434.99999999999994 in JS floats
    expect(toMinor(1.15, 2)).toBe(115);
  });

  it('strict mode rejects extra decimals, round mode rounds half-up', () => {
    expect(() => toMinor('1.005', 2)).toThrowError(/amount_too_precise/);
    expect(() => toMinor('1.5', 0)).toThrowError(/amount_too_precise/);
    expect(toMinor('1.005', 2, { mode: 'round' })).toBe(101);
    expect(toMinor('2.5', 0, { mode: 'round' })).toBe(3);
  });

  it('rejects garbage and unsafe sizes', () => {
    expect(() => toMinor('abc', 2)).toThrowError(/invalid_amount/);
    expect(() => toMinor(Number.NaN, 2)).toThrowError(/invalid_amount/);
    expect(() => toMinor(Infinity, 2)).toThrowError(/invalid_amount/);
    expect(() => toMinor('90071992547409.93', 2)).toThrowError(/amount_too_large/);
    expect(() => toMinor('1', 9)).toThrowError(/invalid_amount/);
  });

  it('fromMinor gives exact fixed-decimals strings', () => {
    expect(fromMinor(1250, 2)).toBe('12.50');
    expect(fromMinor(7, 2)).toBe('0.07');
    expect(fromMinor(-1500, 3)).toBe('-1.500');
    expect(fromMinor(1000, 0)).toBe('1000');
    expect(fromMinor(0, 2)).toBe('0.00');
    expect(formatAmountPlain(1999, 2)).toBe('19.99');
  });

  it('round-trips for every digit count', () => {
    for (const digits of [0, 2, 3]) {
      for (const n of [0, 1, 9, 10, 99, 100, 12345, 987654321]) {
        expect(toMinor(fromMinor(n, digits), digits)).toBe(n);
      }
    }
  });

  it('parseMinor / sumMinor guard against unsafe integers', () => {
    expect(parseMinor('1250')).toBe(1250);
    expect(() => parseMinor(1.5)).toThrowError(/amount_too_large/);
    expect(() => parseMinor('x')).toThrowError();
    expect(sumMinor([1, 2, 3])).toBe(6);
    expect(sumMinor([])).toBe(0);
    expect(() => sumMinor([Number.MAX_SAFE_INTEGER, 1])).toThrowError(/amount_too_large/);
  });
});

describe('typed amount input (Arabic digits & separators)', () => {
  it.each([
    ['١٢٫٥٠', '12.50'], ['١٬٢٥٠٫٠٠', '1250.00'], ['1,500', '1500'], ['12,5', '12.5'],
    ['1,234.50', '1234.50'], ['1.234,50', '1234.50'], ['1,234,567', '1234567'], [' ١٠ ', '10'],
    ['۱۲٫۵', '12.5'],
  ])('normalizeAmountInput(%s) = %s', (input, expected) => {
    expect(normalizeAmountInput(input)).toBe(expected);
  });

  it('parseAmountInput returns minor units per currency digits', () => {
    expect(parseAmountInput('١٢٫٥٠', 2)).toBe(1250);
    expect(parseAmountInput('1,500', 3)).toBe(1_500_000);
    expect(parseAmountInput('1,5', 3)).toBe(1500);
    expect(parseAmountInput('300', 0)).toBe(300);
  });

  it('rejects non-numeric text and too many decimals', () => {
    expect(() => parseAmountInput('', 2)).toThrowError(/invalid_amount/);
    expect(() => parseAmountInput('12a', 2)).toThrowError(/invalid_amount/);
    expect(() => parseAmountInput('-5', 2)).toThrowError(/invalid_amount/);
    expect(() => parseAmountInput('1.234', 2)).toThrowError(/amount_too_precise/);
  });
});

describe('convertMinor: identical to SQL public.convert_minor()', () => {
  // The same cases are asserted in supabase/tests/02_money_fx_currencies.sql
  it.each([
    [100000, '50', 2, 2, 5_000_000],          // $1000.00 x 50
    [100000, '48.5', 2, 2, 4_850_000],
    [1500, '160', 3, 2, 24_000],              // 1.500 KWD x 160 = 240.00 EGP
    [1, '160', 3, 2, 16],                     // 1 fils
    [1000, '0.33', 0, 2, 33_000],             // 1000 yen x 0.33 = 330.00 EGP
    [1, '50.5', 2, 2, 51],                    // half-up
    [1, '50.4', 2, 2, 50],
    [12345, '3.3333333333', 2, 2, 41150],
    [6000, invertRate('60'), 2, 2, 100],      // 60.00 EGP at 1/60 = $1.00
    [0, '50', 2, 2, 0],
  ])('convertMinor(%i, %s, %i->%i) = %i', (amt, rate, from, to, expected) => {
    expect(convertMinor(amt, rate, from, to)).toBe(expected);
  });

  it('rounds the rate to the stored 10 decimals first (like the DB lookup)', () => {
    expect(normalizeRate('0.01666666666666')).toBe('0.0166666667');
    expect(convertMinor(6000, 1 / 60, 2, 2)).toBe(100);
  });

  it('rejects non-positive rates', () => {
    expect(() => convertMinor(100, 0, 2, 2)).toThrowError(/rate must be/);
    expect(() => convertMinor(100, -1, 2, 2)).toThrowError(/rate must be/);
    expect(() => normalizeRate('abc')).toThrowError(AppError);
  });

  it('inverse / cross / effective rates', () => {
    expect(invertRate('50')).toBe('0.02');
    expect(invertRate('0.02')).toBe('50');
    expect(crossRate('50', '0.27')).toBe('13.5');
    // $200.00 given, 10,000.00 EGP received => 50
    expect(effectiveRate(20000, 2, 1_000_000, 2)).toBe('50');
    // 1.500 KWD -> 240.00 EGP => 160
    expect(effectiveRate(1500, 3, 24000, 2)).toBe('160');
    expect(() => effectiveRate(0, 2, 100, 2)).toThrowError(/given amount/);
  });
});

describe('formatMoney (ar-EG)', () => {
  it('uses Arabic-Indic digits and the currency symbol by default', () => {
    expect(strip(formatMoney(125000, egp))).toBe('١٬٢٥٠٫٠٠ ج.م');
  });
  it('supports latin digits', () => {
    expect(strip(formatMoney(125000, egp, { digits: 'latn' }))).toBe('1,250.00 ج.م');
  });
  it('honours the minor-unit digits of each currency', () => {
    expect(strip(formatMoney(-1500, kwd))).toBe('-١٫٥٠٠ د.ك');
    expect(strip(formatMoney(1000, jpy, { digits: 'latn' }))).toBe('1,000 ¥');
  });
  it('options: no symbol, sign, trim zeros', () => {
    expect(formatMoney(5, egp, { digits: 'latn', symbol: false, signed: true })).toBe('+0.05');
    expect(strip(formatMoney(100000, egp, { digits: 'latn', trimZeros: true }))).toBe('1,000 ج.م');
    expect(strip(formatMoney(100050, egp, { digits: 'latn', trimZeros: true }))).toBe('1,000.50 ج.م');
  });
  it('is exact for large amounts (no float rounding)', () => {
    expect(formatMoney(900_719_925_474_099, egp, { digits: 'latn', symbol: false })).toBe('9,007,199,254,740.99');
  });
  it('formats rates', () => {
    expect(formatRate('50.5000000000', 'latn')).toBe('50.5');
    expect(formatRate('0.0166666667', 'latn')).toBe('0.01666667');
  });
});

describe('split helpers', () => {
  it('remainderFor completes the last part', () => {
    expect(remainderFor(50000, [30000])).toBe(20000);
    expect(() => remainderFor(50000, [30000, 20000])).toThrowError(/split_total_mismatch/);
    expect(() => remainderFor(50000, [60000])).toThrowError(/split_total_mismatch/);
  });
  it('splitEvenly adds up exactly', () => {
    expect(splitEvenly(1000, 3)).toEqual([334, 333, 333]);
    expect(splitEvenly(10, 2)).toEqual([5, 5]);
    expect(splitEvenly(7, 7)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    for (const [total, n] of [[99999, 7], [101, 2], [20, 20]] as const) {
      expect(sumMinor(splitEvenly(total, n))).toBe(total);
    }
    expect(() => splitEvenly(1000, 1)).toThrowError(/split_parts_invalid/);
    expect(() => splitEvenly(1000, 21)).toThrowError(/split_parts_invalid/);
    expect(() => splitEvenly(3, 5)).toThrowError(/split_total_mismatch/);
  });
});

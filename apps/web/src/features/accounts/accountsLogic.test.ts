import { describe, expect, it } from 'vitest';
import { CurrencyRegistry } from '@expense/shared';
import { RateBook } from '../rates';
import { donutData, moveItem, openingDelta, parseSigned, reconcileDelta, typeLabel } from './accountsLogic';

const reg = new CurrencyRegistry();
const rates = new RateBook([{ from: 'USD', to: 'EGP', rate: '50', effectiveDate: '2026-11-28' }, { from: 'SAR', to: 'EGP', rate: '13', effectiveDate: '2026-11-28' }], 'EGP');
const acc = (id: string, ccy: string, bal: number) => ({ id, name: id, currencyCode: ccy, balanceMinor: bal, color: '#000000' });

describe('parseSigned', () => {
  it('parses plain, negative, Arabic digits and separators', () => {
    expect(parseSigned('1500.5', 2)).toBe(150050);
    expect(parseSigned('-200', 2)).toBe(-20000);
    expect(parseSigned('−200', 2)).toBe(-20000);          // typographic minus
    expect(parseSigned('١٢٣٫٥', 2)).toBe(12350);
    expect(parseSigned('1,234.50', 2)).toBe(123450);
    expect(parseSigned('5', 0)).toBe(5);
    expect(parseSigned('1.234', 3)).toBe(1234);
  });
  it('rejects garbage, empty and too many decimals', () => {
    for (const bad of ['', '-', '.', 'abc', '1.2.3', '12.345']) expect(parseSigned(bad, 2)).toBeNull();
  });
});

describe('moveItem', () => {
  it('moves forward and backward; out-of-range is a no-op copy', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    const l = ['a', 'b']; const same = moveItem(l, 0, 5);
    expect(same).toEqual(l); expect(same).not.toBe(l);
  });
});

describe('donutData', () => {
  it('converts every source to the base currency and sums to 100%', () => {
    const d = donutData([acc('cash', 'EGP', 100000), acc('usd', 'USD', 2000), acc('sar', 'SAR', 10000)], rates, 'EGP', reg);
    expect(d.slices.map((s) => s.baseMinor)).toEqual([100000, 100000, 130000]);
    expect(d.totalMinor).toBe(330000);
    expect(d.slices.reduce((s, x) => s + x.pct, 0)).toBeCloseTo(100, 6);
  });
  it('a missing rate or a non-positive balance is listed as skipped, never guessed or drawn', () => {
    const d = donutData([acc('cash', 'EGP', 100), acc('eur', 'EUR', 500), acc('neg', 'EGP', -50), acc('zero', 'EGP', 0)], rates, 'EGP', reg);
    expect(d.slices).toHaveLength(1);
    expect(d.skipped).toEqual([{ name: 'eur', reason: 'no_rate' }, { name: 'neg', reason: 'not_positive' }]);
  });
  it('no slices at all gives an empty donut with total 0', () => {
    expect(donutData([], rates, 'EGP', reg)).toEqual({ slices: [], totalMinor: 0, skipped: [] });
  });
});

describe('misc', () => {
  it('typeLabel: built-in, custom, and a deleted custom type falls back to "other"', () => {
    const custom = [{ id: 't1', name: 'جمعية شغل', icon: null }];
    expect(typeLabel({ type: 'cash', typeId: null }, custom)).toBe('كاش');
    expect(typeLabel({ type: 'other', typeId: 't1' }, custom)).toBe('جمعية شغل');
    expect(typeLabel({ type: 'other', typeId: 'gone' }, custom)).toBe('غير ذلك');
  });
  it('deltas', () => {
    expect(reconcileDelta(9000, 10000)).toBe(-1000);
    expect(reconcileDelta(10000, 10000)).toBe(0);
    expect(openingDelta(500, 200)).toBe(300);
  });
});

import { describe, expect, it } from 'vitest';
import { CurrencyRegistry } from '@expense/shared';
import { RateBook } from './rates';
import { computeTotals } from './totals';
import { monthEnd, monthGrid, shiftMonth, dayLabel } from './calendar';
import { groupEntries, summarize, type TxRow } from '@/data/summary';
import { applyEffects, effects, matchesFilters, negate } from '@/data/optimistic';

const reg = new CurrencyRegistry();
const rates = new RateBook([{ from: 'USD', to: 'EGP', rate: '50', effectiveDate: '2026-11-28' }], 'EGP');

describe('totals', () => {
  it('sums in the base currency with a per-currency breakdown; missing rates are listed, not guessed', () => {
    const t = computeTotals([{ currencyCode: 'EGP', balanceMinor: 100000 }, { currencyCode: 'EGP', balanceMinor: 50000 }, { currencyCode: 'USD', balanceMinor: 20000 }, { currencyCode: 'KWD', balanceMinor: 5000 }], rates, 'EGP', reg);
    expect(t.totalBaseMinor).toBe(150000 + 1_000_000);
    expect(t.byCurrency.map((c) => [c.code, c.balanceMinor, c.baseMinor])).toEqual([['EGP', 150000, 150000], ['KWD', 5000, null], ['USD', 20000, 1_000_000]]);
    expect(t.missing).toEqual(['KWD']);
  });
});

describe('calendar', () => {
  it('month helpers (Saturday-first weeks)', () => {
    expect(monthEnd('2026-02')).toBe('2026-02-28'); expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01'); expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    const g = monthGrid('2026-11');                      // 1 Nov 2026 is a Sunday => one empty cell after Saturday
    expect(g[0]!.slice(0, 3)).toEqual([null, '2026-11-01', '2026-11-02']);
    expect(g.flat().filter(Boolean)).toHaveLength(30); expect(g.every((w) => w.length === 7)).toBe(true);
  });
  it('day labels', () => { expect(dayLabel('2026-11-28', '2026-11-28')).toBe('النهارده'); expect(dayLabel('2026-11-27', '2026-11-28')).toBe('امبارح'); });
});

const row = (o: Partial<TxRow>): TxRow => ({ id: 'x', kind: 'expense', amountMinor: 100, currencyCode: 'EGP', fxRateToBase: '1', baseCurrencyCode: 'EGP', amountBaseMinor: 100, accountId: 'a', toAccountId: null, toAmountMinor: null, feeMinor: 0, feeBaseMinor: 0, categoryId: null, occurredOn: '2026-11-28', note: null, groupId: null, clientId: null, needsReview: false, needsReviewReason: null, deletedAt: null, version: 1, ...o });

describe('day summary & grouping', () => {
  it('excludes savings/debts, counts transfer fees as expenses, ignores plain transfers', () => {
    const s = summarize([row({ amountBaseMinor: 500 }), row({ id: 'i', kind: 'income', amountBaseMinor: 2000 }), row({ id: 'sv', categoryId: 'savings', amountBaseMinor: 9999 }),
      row({ id: 't', kind: 'transfer', amountBaseMinor: 7000, feeBaseMinor: 25, feeMinor: 25 })], new Set(['savings']));
    expect(s).toEqual({ incomeBaseMinor: 2000, expenseBaseMinor: 525, count: 4 });
  });
  it('a split payment is ONE entry', () => {
    const e = groupEntries([row({ id: '1', groupId: 'g', amountBaseMinor: 300 }), row({ id: '2', groupId: 'g', amountBaseMinor: 200 }), row({ id: '3' })]);
    expect(e).toHaveLength(2); expect(e[0]!.totalBaseMinor).toBe(500);
  });
});

describe('balance effects', () => {
  it('expense/income/transfer(+fee, cross-currency) and planned dates', () => {
    expect([...effects(row({ amountMinor: 100 }), '2026-11-28')]).toEqual([['a', -100]]);
    expect([...effects(row({ kind: 'income', amountMinor: 100 }), '2026-11-28')]).toEqual([['a', 100]]);
    expect([...effects(row({ kind: 'transfer', amountMinor: 1000, feeMinor: 25, toAccountId: 'b', toAmountMinor: 49500 }), '2026-11-28')]).toEqual([['a', -1025], ['b', 49500]]);
    expect(effects(row({ occurredOn: '2026-12-01' }), '2026-11-28').size).toBe(0);
  });
  it('apply/negate', () => {
    const b = [{ accountId: 'a', balanceMinor: 1000 }] as never;
    const d = effects(row({ amountMinor: 100 }), '2026-11-28');
    expect(applyEffects(b, [d])[0]!.balanceMinor).toBe(900);
    expect(applyEffects(b, [d, negate(d)])[0]!.balanceMinor).toBe(1000);
  });
  it('filters', () => {
    expect(matchesFilters(row({ note: 'قهوة سادة' }), { search: 'قهوة' })).toBe(true);
    expect(matchesFilters(row({}), { from: '2026-11-29' })).toBe(false);
    expect(matchesFilters(row({ toAccountId: 'b', kind: 'transfer' }), { accountId: 'b' })).toBe(true);
  });
});

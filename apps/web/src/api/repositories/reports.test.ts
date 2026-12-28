import { describe, expect, it } from 'vitest';
import { AppError } from '@expense/shared';
import { createMockDb, fail, ok } from '../testing/mockSupabase';
import { categoryBreakdown, createReportsRepo, type CategoryMonth } from './reports';

const cm = (o: Partial<CategoryMonth>): CategoryMonth => ({ month: '2026-11-01', categoryId: 'c', categoryName: 'x', excluded: false, baseCurrency: 'EGP', txCount: 1, totalBaseMinor: 0, ...o });

describe('reports repository', () => {
  it('daily maps the view and filters by range', async () => {
    const m = createMockDb();
    m.queue('v_daily_summary', ok([{ day: '2026-11-28', base_currency_code: 'EGP', income_base_minor: '0', expense_base_minor: '15050', other_in_base_minor: 0, other_out_base_minor: '500', net_base_minor: '-15050', tx_count: 3 }]));
    const [d] = await createReportsRepo(m.db).daily({ from: '2026-11-01', to: '2026-11-30' });
    expect(d).toEqual({ period: '2026-11-28', baseCurrency: 'EGP', incomeBaseMinor: 0, expenseBaseMinor: 15050, otherInBaseMinor: 0, otherOutBaseMinor: 500, netBaseMinor: -15050, txCount: 3 });
    expect(m.chains[0]!.has('gte', ['day', '2026-11-01'])).toBe(true);
    expect(m.chains[0]!.has('lte', ['day', '2026-11-30'])).toBe(true);
  });

  it('weekly uses week_start', async () => {
    const m = createMockDb();
    m.queue('v_weekly_summary', ok([{ week_start: '2026-11-23', base_currency_code: 'EGP', income_base_minor: 1, expense_base_minor: 2, other_in_base_minor: 0, other_out_base_minor: 0, net_base_minor: -1, tx_count: 2 }]));
    expect((await createReportsRepo(m.db).weekly())[0]!.period).toBe('2026-11-23');
  });

  it('monthlyByCategory maps rows', async () => {
    const m = createMockDb();
    m.queue('v_monthly_expense_by_category', ok([{ month: '2026-11-01', category_id: null, category_name: 'بدون فئة', excluded: false, base_currency_code: 'EGP', tx_count: 2, total_base_minor: '900' }]));
    expect((await createReportsRepo(m.db).monthlyByCategory())[0]).toMatchObject({ categoryId: null, categoryName: 'بدون فئة', totalBaseMinor: 900 });
  });

  it('flows can filter by kind', async () => {
    const m = createMockDb(); m.queue('v_flows', ok([{ tx_id: 't', entry_id: 'e', day: '2026-11-28', kind: 'expense', category_id: 'c', account_id: 'a', currency_code: 'USD', amount_minor: 100, base_currency_code: 'EGP', amount_base_minor: 5000, excluded: false }]));
    const [f] = await createReportsRepo(m.db).flows({ kind: 'expense' });
    expect(f).toMatchObject({ currencyCode: 'USD', amountBaseMinor: 5000 });
    expect(m.chains[0]!.has('eq', ['kind', 'expense'])).toBe(true);
  });

  it('invalid dates and database errors are normalised', async () => {
    const m = createMockDb();
    expect(AppError.is(await createReportsRepo(m.db).daily({ from: 'nope' }).catch((e) => e), 'validation')).toBe(true);
    m.queue('v_daily_summary', fail('permission denied', '42501'));
    expect(AppError.is(await createReportsRepo(m.db).daily().catch((e) => e), 'forbidden')).toBe(true);
  });
});

describe('categoryBreakdown (pure)', () => {
  it('sorts, merges, excludes savings/debts and gives exact percentages', () => {
    const r = categoryBreakdown([
      cm({ categoryId: 'f', categoryName: 'أكل', totalBaseMinor: 7500, txCount: 3 }),
      cm({ categoryId: 't', categoryName: 'مواصلات', totalBaseMinor: 2500, txCount: 2 }),
      cm({ categoryId: 'f', categoryName: 'أكل', totalBaseMinor: 0, txCount: 0, month: '2026-10-01' }),
      cm({ categoryId: 's', categoryName: 'ادخار', excluded: true, totalBaseMinor: 99999 }),
    ]);
    expect(r.map((x) => [x.name, x.percent])).toEqual([['أكل', 75], ['مواصلات', 25]]);
  });
  it('filters by month; handles zero total', () => {
    expect(categoryBreakdown([cm({ totalBaseMinor: 100, month: '2026-10-01' })], '2026-11-01')).toEqual([]);
    expect(categoryBreakdown([cm({ totalBaseMinor: 0 })])[0]!.percent).toBe(0);
  });
});

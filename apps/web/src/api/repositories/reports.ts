import { isoDate } from '@expense/shared';
import { Db, guard, num, str, unwrap } from './base';

type Row = Record<string, unknown>;
export interface PeriodSummary {
  period: string; baseCurrency: string; incomeBaseMinor: number; expenseBaseMinor: number;
  otherInBaseMinor: number; otherOutBaseMinor: number; netBaseMinor: number; txCount: number;
}
export interface CategoryMonth {
  month: string; categoryId: string | null; categoryName: string; excluded: boolean;
  baseCurrency: string; txCount: number; totalBaseMinor: number;
}
export interface FlowRow {
  txId: string; entryId: string; day: string; kind: 'income' | 'expense'; categoryId: string | null;
  accountId: string; currencyCode: string; amountMinor: number; baseCurrency: string; amountBaseMinor: number; excluded: boolean;
}
export interface CategoryShare { categoryId: string | null; name: string; totalBaseMinor: number; txCount: number; percent: number }

const summary = (key: string) => (r: Row): PeriodSummary => ({
  period: String(r[key]), baseCurrency: String(r.base_currency_code), incomeBaseMinor: num(r.income_base_minor),
  expenseBaseMinor: num(r.expense_base_minor), otherInBaseMinor: num(r.other_in_base_minor),
  otherOutBaseMinor: num(r.other_out_base_minor), netBaseMinor: num(r.net_base_minor), txCount: num(r.tx_count),
});

/** pure: ordinary expenses of one month by category, biggest first, with exact percentages (1 decimal) */
export function categoryBreakdown(rows: CategoryMonth[], month?: string): CategoryShare[] {
  const m = new Map<string, CategoryShare>();
  for (const r of rows) {
    if (r.excluded || (month && r.month !== month)) continue;
    const k = r.categoryId ?? '__none__';
    const cur = m.get(k) ?? { categoryId: r.categoryId, name: r.categoryName, totalBaseMinor: 0, txCount: 0, percent: 0 };
    cur.totalBaseMinor += r.totalBaseMinor; cur.txCount += r.txCount; m.set(k, cur);
  }
  const list = [...m.values()].sort((a, b) => b.totalBaseMinor - a.totalBaseMinor);
  const total = list.reduce((s, x) => s + x.totalBaseMinor, 0);
  for (const x of list) x.percent = total === 0 ? 0 : Math.round((x.totalBaseMinor * 1000) / total) / 10;
  return list;
}

export function createReportsRepo(db: Db) {
  const range = (from?: string, to?: string) => { if (from) isoDate.parse(from); if (to) isoDate.parse(to); };
  return {
    daily: (o: { from?: string; to?: string } = {}): Promise<PeriodSummary[]> => guard(async () => {
      range(o.from, o.to);
      let q = db.from('v_daily_summary').select('*');
      if (o.from) q = q.gte('day', o.from);
      if (o.to) q = q.lte('day', o.to);
      return (unwrap(await q.order('day', { ascending: false })) as Row[]).map(summary('day'));
    }),

    weekly: (o: { from?: string; to?: string } = {}): Promise<PeriodSummary[]> => guard(async () => {
      range(o.from, o.to);
      let q = db.from('v_weekly_summary').select('*');
      if (o.from) q = q.gte('week_start', o.from);
      if (o.to) q = q.lte('week_start', o.to);
      return (unwrap(await q.order('week_start', { ascending: false })) as Row[]).map(summary('week_start'));
    }),

    monthlyByCategory: (o: { from?: string; to?: string } = {}): Promise<CategoryMonth[]> => guard(async () => {
      range(o.from, o.to);
      let q = db.from('v_monthly_expense_by_category').select('*');
      if (o.from) q = q.gte('month', o.from);
      if (o.to) q = q.lte('month', o.to);
      return (unwrap(await q.order('month', { ascending: false }).order('total_base_minor', { ascending: false })) as Row[]).map((r) => ({
        month: String(r.month), categoryId: str(r.category_id), categoryName: String(r.category_name), excluded: Boolean(r.excluded),
        baseCurrency: String(r.base_currency_code), txCount: num(r.tx_count), totalBaseMinor: num(r.total_base_minor),
      }));
    }),

    flows: (o: { from?: string; to?: string; kind?: 'income' | 'expense' } = {}): Promise<FlowRow[]> => guard(async () => {
      range(o.from, o.to);
      let q = db.from('v_flows').select('*');
      if (o.from) q = q.gte('day', o.from);
      if (o.to) q = q.lte('day', o.to);
      if (o.kind) q = q.eq('kind', o.kind);
      return (unwrap(await q.order('day', { ascending: false })) as Row[]).map((r) => ({
        txId: String(r.tx_id), entryId: String(r.entry_id), day: String(r.day), kind: r.kind as FlowRow['kind'],
        categoryId: str(r.category_id), accountId: String(r.account_id), currencyCode: String(r.currency_code),
        amountMinor: num(r.amount_minor), baseCurrency: String(r.base_currency_code), amountBaseMinor: num(r.amount_base_minor),
        excluded: Boolean(r.excluded),
      }));
    }),
  };
}
export type ReportsRepo = ReturnType<typeof createReportsRepo>;

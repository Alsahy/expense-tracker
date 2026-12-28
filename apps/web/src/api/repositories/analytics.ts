import { AppError, isoDate, uuid } from '@expense/shared';
import { Db, callRpc, guard, num, nullableNum, str } from './base';

type Row = Record<string, unknown>;

/** Filters shared by every report. `currency: null` = everything in the base currency (stored base amounts);
 *  a code = only that currency's rows in their own units. `accountIds` empty/undefined = all sources. */
export interface ReportFilter { from: string; to: string; accountIds?: readonly string[]; currency?: string | null }

export interface ReportSummary {
  incomeMinor: number; expenseMinor: number; netMinor: number; otherInMinor: number; otherOutMinor: number;
  entries: number; days: number; avgDailyExpenseMinor: number; currencyCode: string;
}
export interface CategoryRow { categoryId: string | null; name: string; icon: string | null; color: string | null; totalMinor: number; entries: number; percent: number }
export interface TrendPoint { bucket: string; incomeMinor: number; expenseMinor: number }
export interface MonthRow { month: string; incomeMinor: number; expenseMinor: number; netMinor: number }
export interface AccountRow { accountId: string; name: string; type: string; accountCurrency: string; incomeMinor: number; expenseMinor: number; netMinor: number; entries: number }
export interface EntryRow { entryId: string; txId: string; day: string; categoryId: string | null; categoryName: string; note: string | null; amountMinor: number; parts: number; currencyCode: string }
export interface Runway {
  baseCurrency: string; totalBaseMinor: number; avgDailyExpenseMinor: number; windowDays: number;
  runwayDays: number | null; currenciesMissing: number; oldestRateDate: string | null; hasExpenses: boolean;
}
export interface FxEffectRow {
  currencyCode: string; netMinor: number; recordedBaseMinor: number; currentBaseMinor: number | null;
  gainLossBaseMinor: number | null; rateToBase: string | null; rateDate: string | null; rateMissing: boolean;
}
export type BudgetState = 'ok' | 'near' | 'over';
export interface BudgetRow { categoryId: string; name: string; icon: string | null; color: string | null; budgetMinor: number; spentMinor: number; percent: number; alertPct: number; status: BudgetState }
export interface TopOptions { kind?: 'income' | 'expense'; sort?: 'amount' | 'date'; limit?: number; categoryId?: string | null; uncategorized?: boolean }

function args(f: ReportFilter): { p_from: string; p_to: string; p_accounts: string[] | null; p_currency: string | null } {
  isoDate.parse(f.from); isoDate.parse(f.to);
  if (f.from > f.to) throw new AppError('invalid_range');
  const ids = (f.accountIds ?? []).map((i) => uuid.parse(i));
  return { p_from: f.from, p_to: f.to, p_accounts: ids.length ? ids : null, p_currency: f.currency ?? null };
}

/** Analytics: every number is computed by SQL functions (see migration 11); this only maps the rows. */
export function createAnalyticsRepo(db: Db) {
  const rows = async (name: Parameters<typeof callRpc>[1], a: Record<string, unknown>) => ((await callRpc<Row[]>(db, name, a)) ?? []);
  return {
    summary: (f: ReportFilter): Promise<ReportSummary> => guard(async () => {
      const r = (await rows('report_summary', args(f)))[0];
      if (!r) throw new AppError('unknown');
      return { incomeMinor: num(r.income_minor), expenseMinor: num(r.expense_minor), netMinor: num(r.net_minor), otherInMinor: num(r.other_in_minor), otherOutMinor: num(r.other_out_minor),
        entries: num(r.entries), days: num(r.days), avgDailyExpenseMinor: num(r.avg_daily_expense_minor), currencyCode: String(r.currency_code) };
    }),

    byCategory: (f: ReportFilter): Promise<CategoryRow[]> => guard(async () =>
      (await rows('report_by_category', args(f))).map((r) => ({ categoryId: str(r.category_id), name: String(r.name), icon: str(r.icon), color: str(r.color),
        totalMinor: num(r.total_minor), entries: num(r.entries), percent: num(r.percent) }))),

    trend: (f: ReportFilter, bucket: 'day' | 'week' = 'day'): Promise<TrendPoint[]> => guard(async () =>
      (await rows('report_trend', { ...args(f), p_bucket: bucket })).map((r) => ({ bucket: String(r.bucket), incomeMinor: num(r.income_minor), expenseMinor: num(r.expense_minor) }))),

    monthly: (f: ReportFilter): Promise<MonthRow[]> => guard(async () =>
      (await rows('report_monthly', args(f))).map((r) => ({ month: String(r.month), incomeMinor: num(r.income_minor), expenseMinor: num(r.expense_minor), netMinor: num(r.net_minor) }))),

    byAccount: (f: ReportFilter): Promise<AccountRow[]> => guard(async () =>
      (await rows('report_by_account', args(f))).map((r) => ({ accountId: String(r.account_id), name: String(r.name), type: String(r.type), accountCurrency: String(r.account_currency),
        incomeMinor: num(r.income_minor), expenseMinor: num(r.expense_minor), netMinor: num(r.net_minor), entries: num(r.entries) }))),

    /** top entries (a split payment is one entry) or, with `categoryId` / `uncategorized`, the drill-down of one category */
    entries: (f: ReportFilter, o: TopOptions = {}): Promise<EntryRow[]> => guard(async () => {
      if (o.categoryId) uuid.parse(o.categoryId);
      return (await rows('report_top_entries', { ...args(f), p_category: o.categoryId ?? null, p_uncategorized: o.uncategorized ?? false,
        p_kind: o.kind ?? 'expense', p_sort: o.sort ?? 'amount', p_limit: Math.min(Math.max(Math.trunc(o.limit ?? 5) || 5, 1), 500) }))
        .map((r) => ({ entryId: String(r.entry_id), txId: String(r.tx_id), day: String(r.day), categoryId: str(r.category_id), categoryName: String(r.category_name),
          note: str(r.note), amountMinor: num(r.amount_minor), parts: num(r.parts), currencyCode: String(r.currency_code) }));
    }),

    runway: (windowDays = 30): Promise<Runway> => guard(async () => {
      const r = (await rows('report_runway', { p_window_days: windowDays }))[0];
      if (!r) throw new AppError('unknown');
      return { baseCurrency: String(r.base_currency), totalBaseMinor: num(r.total_base_minor), avgDailyExpenseMinor: num(r.avg_daily_expense_minor), windowDays: num(r.window_days),
        runwayDays: nullableNum(r.runway_days), currenciesMissing: num(r.currencies_missing), oldestRateDate: str(r.oldest_rate_date), hasExpenses: Boolean(r.has_expenses) };
    }),

    fxEffect: (): Promise<FxEffectRow[]> => guard(async () =>
      (await rows('report_fx_effect', {})).map((r) => ({ currencyCode: String(r.currency_code), netMinor: num(r.net_minor), recordedBaseMinor: num(r.recorded_base_minor),
        currentBaseMinor: nullableNum(r.current_base_minor), gainLossBaseMinor: nullableNum(r.gain_loss_base_minor), rateToBase: r.rate_to_base == null ? null : String(r.rate_to_base),
        rateDate: str(r.rate_date), rateMissing: Boolean(r.rate_missing) }))),

    budgets: (month?: string): Promise<BudgetRow[]> => guard(async () => {
      if (month) isoDate.parse(month);
      return (await rows('budget_status', { p_month: month ?? null })).map((r) => ({ categoryId: String(r.category_id), name: String(r.name), icon: str(r.icon), color: str(r.color),
        budgetMinor: num(r.budget_minor), spentMinor: num(r.spent_minor), percent: num(r.percent), alertPct: num(r.alert_pct), status: r.status as BudgetState }));
    }),

    /** amountBaseMinor null/0 removes the budget */
    setBudget: (categoryId: string, amountBaseMinor: number | null, alertPct = 80): Promise<void> => guard(async () => {
      uuid.parse(categoryId);
      if (amountBaseMinor !== null && (!Number.isSafeInteger(amountBaseMinor) || amountBaseMinor < 0)) throw new AppError('amount_invalid');
      if (!Number.isInteger(alertPct) || alertPct < 1 || alertPct > 100) throw new AppError('validation', { message: 'نسبة التنبيه من 1 لـ 100' });
      await callRpc<null>(db, 'set_category_budget', { p_category_id: categoryId, p_amount_base_minor: amountBaseMinor, p_alert_pct: alertPct });
    }),
  };
}
export type AnalyticsRepo = ReturnType<typeof createAnalyticsRepo>;

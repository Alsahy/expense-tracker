import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppError } from '@expense/shared';
import type {
  AccountRow, BudgetRow, CategoryRow, EntryRow, FxEffectRow, MonthRow, ReportFilter, ReportSummary, Runway, TopOptions, TrendPoint,
} from '@/api/repositories';
import { keys } from './queries';
import { useServices } from './services';

/**
 * Report queries live UNDER the balances key on purpose: every transaction / account change already invalidates
 * ['balances'], so every report refreshes by itself and nothing is recomputed in the browser.
 */
export const rkey = (...parts: unknown[]) => [...keys.balances, 'report', ...parts] as const;
const STALE = 30_000;
type Repo = ReturnType<typeof useServices>['repos']['analytics'];

function useRpt<T>(key: readonly unknown[], fn: (r: Repo) => Promise<T>, enabled = true) {
  const { repos } = useServices();
  return useQuery<T>({ queryKey: key, queryFn: () => fn(repos.analytics), staleTime: STALE, enabled });
}

export const useSummary = (f: ReportFilter | null) => useRpt<ReportSummary>(rkey('summary', f), (r) => r.summary(f!), !!f);
export const useByCategory = (f: ReportFilter | null) => useRpt<CategoryRow[]>(rkey('category', f), (r) => r.byCategory(f!), !!f);
export const useTrend = (f: ReportFilter | null, bucket: 'day' | 'week') => useRpt<TrendPoint[]>(rkey('trend', f, bucket), (r) => r.trend(f!, bucket), !!f);
export const useMonthly = (f: ReportFilter | null) => useRpt<MonthRow[]>(rkey('monthly', f), (r) => r.monthly(f!), !!f);
export const useByAccount = (f: ReportFilter | null) => useRpt<AccountRow[]>(rkey('account', f), (r) => r.byAccount(f!), !!f);
export const useEntries = (f: ReportFilter | null, o: TopOptions, enabled = true) => useRpt<EntryRow[]>(rkey('entries', f, o), (r) => r.entries(f!, o), !!f && enabled);
export const useRunway = (windowDays: number) => useRpt<Runway>(rkey('runway', windowDays), (r) => r.runway(windowDays));
export const useFxEffect = () => useRpt<FxEffectRow[]>(rkey('fx'), (r) => r.fxEffect());
export const useBudgets = (month: string | null) => useRpt<BudgetRow[]>(rkey('budgets', month), (r) => r.budgets(month ?? undefined), !!month);

export function useSetBudget() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<void, AppError, { categoryId: string; amountMinor: number | null; alertPct?: number }>({
    mutationFn: (v) => repos.analytics.setBudget(v.categoryId, v.amountMinor, v.alertPct),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: rkey('budgets') }); },
  });
}

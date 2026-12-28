import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CurrencyRegistry, SEED_CURRENCIES, todayInTimezone, type CurrencyMeta } from '@expense/shared';
import type { AccountBalance, Category, Settings } from '@/api/repositories';
import { RateBook } from '@/features/rates';
import type { CategoryView, FormCtx } from '@/features/add/formLogic';
import { useServices } from './services';
import { useSyncOptional, useSyncStatus } from '@/sync/context';
import { overlayBalances, overlayTx } from '@/sync/overlay';
import type { TxFilters } from './optimistic';
import type { TxRow } from './summary';

export const keys = {
  settings: ['settings'] as const, currencies: ['currencies'] as const, balances: ['balances'] as const,
  categories: ['categories'] as const, rates: ['rates'] as const, tx: (f: TxFilters) => ['tx', f] as const,
};
const STALE = 30_000;

export const useSettings = () => { const { repos } = useServices(); return useQuery<Settings | null>({ queryKey: keys.settings, queryFn: () => repos.settings.get(), staleTime: 5 * 60_000 }); };
/** writes still on the device / on their way are laid over the server data, so offline (or just-saved) never looks like "lost" */
export function useOverlayBalances() {
  const sync = useSyncOptional(); const rev = useSyncStatus().rev; const engine = sync?.engine;
  return useCallback((b: AccountBalance[]) => (engine ? overlayBalances(b, engine.overlayOps()) : b), [engine, rev]); // eslint-disable-line react-hooks/exhaustive-deps
}
export const useBalances = () => { const { repos } = useServices(); const select = useOverlayBalances(); return useQuery<AccountBalance[]>({ queryKey: keys.balances, queryFn: () => repos.accounts.balances(), staleTime: STALE, select }); };
export const useCategories = () => { const { repos } = useServices(); return useQuery<Category[]>({ queryKey: keys.categories, queryFn: () => repos.categories.list(), staleTime: 5 * 60_000 }); };
export const useRateRows = () => { const { repos } = useServices(); return useQuery({ queryKey: keys.rates, queryFn: () => repos.exchangeRates.list(), staleTime: 5 * 60_000 }); };
export const useCurrencyList = () => {
  const { repos } = useServices();
  return useQuery<CurrencyMeta[]>({ queryKey: keys.currencies, staleTime: Infinity, queryFn: async () => (await repos.settings.currencies()).map((c) => ({ code: c.code, nameAr: c.nameAr, symbol: c.symbol, minorUnitDigits: c.minorUnitDigits, isActive: c.isActive })) });
};

export function useTransactions(f: TxFilters, enabled = true) {
  const { repos } = useServices();
  const sync = useSyncOptional(); const rev = useSyncStatus().rev; const engine = sync?.engine; const fk = JSON.stringify(f);
  const select = useCallback((rows: TxRow[]) => (engine ? overlayTx(rows, engine.overlayOps(), f) : rows), [engine, rev, fk]); // eslint-disable-line react-hooks/exhaustive-deps
  return useQuery<TxRow[]>({ queryKey: keys.tx(f), enabled, staleTime: STALE, queryFn: () => repos.transactions.list({ ...f, limit: f.limit ?? 500 }), select });
}

/** Everything the Add/Edit forms and the balance widgets need, or `null` while it is still loading */
export function useAppContext(): { ctx: FormCtx | null; isLoading: boolean; error: unknown; refetch: () => void; settings: Settings | null | undefined } {
  const { now } = useServices();
  const settings = useSettings(), bal = useBalances(), cats = useCategories(), rates = useRateRows(), ccy = useCurrencyList();
  const registry = useMemo(() => new CurrencyRegistry(ccy.data && ccy.data.length ? ccy.data : SEED_CURRENCIES), [ccy.data]);
  const base = settings.data?.baseCurrency;
  const rateBook = useMemo(() => new RateBook((rates.data ?? []).map((r) => ({ from: r.from, to: r.to, rate: r.rate, effectiveDate: r.effectiveDate })), base ?? 'EGP'), [rates.data, base]);
  const ctx = useMemo<FormCtx | null>(() => {
    if (!settings.data || !bal.data || !cats.data) return null;
    const categories: CategoryView[] = cats.data.map((c) => ({ id: c.id, name: c.name, kind: c.kind, icon: c.icon, isSystem: c.isSystem, systemKey: c.systemKey, excludeFromTotals: c.excludeFromTotals }));
    return {
      accounts: bal.data.filter((a) => a.isActive).map((a) => ({ id: a.accountId, name: a.name, type: a.type, currencyCode: a.currencyCode, balanceMinor: a.balanceMinor, isActive: a.isActive })),
      categories, baseCurrency: settings.data.baseCurrency, registry, rates: rateBook, today: todayInTimezone(settings.data.timezone, now()),
    };
  }, [settings.data, bal.data, cats.data, registry, rateBook, now]);
  const all = [settings, bal, cats];
  return { ctx, settings: settings.data, isLoading: all.some((q) => q.isLoading), error: all.find((q) => q.error)?.error ?? null, refetch: () => all.forEach((q) => void q.refetch()) };
}

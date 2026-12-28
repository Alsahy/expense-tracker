import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { AppError, toAppError, type CreateAccountInput, type ExchangeRateInput, type UpdateAccountInput } from '@expense/shared';
import type { Account, AccountBalance, AccountTypeRow } from '@/api/repositories';
import { keys, useOverlayBalances } from './queries';
import { useServices } from './services';

export const mkeys = {
  accounts: ['accounts'] as const,
  /** balances INCLUDING archived accounts; lives under keys.balances so one invalidation refreshes the pickers too */
  balancesAll: [...keys.balances, 'all'] as const,
  accountTypes: ['accountTypes'] as const,
  enabledCurrencies: ['enabledCurrencies'] as const,
};

/** one row of the management screen: the account + its computed balance */
export interface ManagedAccount extends Account { balanceMinor: number }

export function useManagedAccounts() {
  const { repos } = useServices();
  const accs = useQuery<Account[]>({ queryKey: mkeys.accounts, queryFn: () => repos.accounts.list({ includeInactive: true }), staleTime: 30_000 });
  const overlay = useOverlayBalances();
  const bals = useQuery<AccountBalance[]>({ queryKey: mkeys.balancesAll, queryFn: () => repos.accounts.balances({ includeInactive: true }), staleTime: 30_000, select: overlay });
  const rows = useMemo<ManagedAccount[]>(() => {
    const b = new Map((bals.data ?? []).map((x) => [x.accountId, x.balanceMinor]));
    return (accs.data ?? [])
      .map((a) => ({ ...a, balanceMinor: b.get(a.id) ?? a.openingBalanceMinor }))
      .sort((x, y) => Number(y.isActive) - Number(x.isActive) || x.sortOrder - y.sortOrder || x.name.localeCompare(y.name));
  }, [accs.data, bals.data]);
  return {
    rows, isLoading: accs.isLoading || bals.isLoading, error: accs.error ?? bals.error ?? null,
    refetch: () => { void accs.refetch(); void bals.refetch(); },
  };
}

export function useAccountTypes() {
  const { repos } = useServices();
  return useQuery<AccountTypeRow[]>({ queryKey: mkeys.accountTypes, queryFn: () => repos.accountTypes.list(), staleTime: 5 * 60_000 });
}
export function useEnabledCurrencies() {
  const { repos } = useServices();
  return useQuery<string[]>({ queryKey: mkeys.enabledCurrencies, queryFn: () => repos.settings.enabledCurrencies(), staleTime: 5 * 60_000 });
}

/** everything that shows balances / pickers must refetch after an account changes */
export const refreshAccounts = (qc: QueryClient) =>
  Promise.all([qc.invalidateQueries({ queryKey: mkeys.accounts }), qc.invalidateQueries({ queryKey: keys.balances })]);

const toBalance = (a: Account, balanceMinor: number, asOf: string): AccountBalance => ({
  accountId: a.id, name: a.name, type: a.type, currencyCode: a.currencyCode, isActive: a.isActive, sortOrder: a.sortOrder,
  openingBalanceMinor: a.openingBalanceMinor, incomeMinor: 0, expenseMinor: 0, transferInMinor: 0, transferOutMinor: 0, feeMinor: 0,
  balanceMinor, plannedNetMinor: 0, asOf,
});

/**
 * New / edited account: write the saved row into BOTH balance caches right away (so the pickers in the
 * income, expense and transfer screens show it instantly), then refetch to get the server's numbers.
 */
function applySaved(qc: QueryClient, a: Account, today: string) {
  for (const key of [keys.balances, mkeys.balancesAll]) {
    qc.setQueryData<AccountBalance[]>(key, (old) => {
      if (!old) return old;
      const i = old.findIndex((x) => x.accountId === a.id);
      const visible = key === mkeys.balancesAll || a.isActive;
      if (i < 0) return visible ? [...old, toBalance(a, a.openingBalanceMinor, today)] : old;
      if (!visible) return old.filter((x) => x.accountId !== a.id);
      const prev = old[i]!;
      // an opening-balance edit moves the computed balance by the same delta
      const next = { ...prev, name: a.name, type: a.type, currencyCode: a.currencyCode, isActive: a.isActive, sortOrder: a.sortOrder,
        balanceMinor: prev.balanceMinor + (a.openingBalanceMinor - prev.openingBalanceMinor), openingBalanceMinor: a.openingBalanceMinor };
      return old.map((x, j) => (j === i ? next : x));
    });
  }
  qc.setQueryData<Account[]>(mkeys.accounts, (old) => {
    if (!old) return old;
    return old.some((x) => x.id === a.id) ? old.map((x) => (x.id === a.id ? a : x)) : [...old, a];
  });
}

export function useSaveAccount(o: { today: string; onError?: (e: AppError) => void }) {
  const { repos, newId } = useServices();
  const qc = useQueryClient();
  return useMutation<Account, AppError, { id?: string; create?: CreateAccountInput; patch?: UpdateAccountInput }>({
    mutationFn: async ({ id, create, patch }) => (id ? repos.accounts.update(id, patch ?? {}) : repos.accounts.create({ clientId: newId(), ...create! })),
    onSuccess: (a) => { applySaved(qc, a, o.today); void refreshAccounts(qc); },
    onError: (e) => o.onError?.(toAppError(e)),
  });
}

export function useArchiveAccount(o: { today: string }) {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<Account, AppError, { id: string; active: boolean }>({
    mutationFn: ({ id, active }) => repos.accounts.setActive(id, active),
    onSuccess: (a) => { applySaved(qc, a, o.today); void refreshAccounts(qc); },
  });
}

/** permanent delete: only for accounts with NO transactions (checked first; the database refuses otherwise) */
export function useDeleteAccount() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<void, AppError, string>({
    mutationFn: async (id) => {
      if (await repos.accounts.hasTransactions(id)) throw new AppError('account_has_transactions');
      await repos.accounts.remove(id);
    },
    onSuccess: (_v, id) => {
      for (const k of [keys.balances, mkeys.balancesAll]) qc.setQueryData<AccountBalance[]>(k, (old) => old?.filter((x) => x.accountId !== id));
      qc.setQueryData<Account[]>(mkeys.accounts, (old) => old?.filter((x) => x.id !== id));
      void refreshAccounts(qc);
    },
  });
}

/** drag & drop: the list reorders instantly, one atomic RPC saves it, a failure rolls everything back */
export function useReorderAccounts() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<number, AppError, string[], { prevAcc?: Account[]; prevBal?: AccountBalance[]; prevAll?: AccountBalance[] }>({
    mutationFn: (ids) => repos.accounts.reorder(ids),
    onMutate: async (ids) => {
      await Promise.all([qc.cancelQueries({ queryKey: mkeys.accounts }), qc.cancelQueries({ queryKey: keys.balances })]);
      const prev = { prevAcc: qc.getQueryData<Account[]>(mkeys.accounts), prevBal: qc.getQueryData<AccountBalance[]>(keys.balances), prevAll: qc.getQueryData<AccountBalance[]>(mkeys.balancesAll) };
      const pos = new Map(ids.map((id, i) => [id, i * 10]));
      qc.setQueryData<Account[]>(mkeys.accounts, (o) => o?.map((a) => (pos.has(a.id) ? { ...a, sortOrder: pos.get(a.id)! } : a)));
      for (const k of [keys.balances, mkeys.balancesAll]) qc.setQueryData<AccountBalance[]>(k, (o) => o?.map((a) => (pos.has(a.accountId) ? { ...a, sortOrder: pos.get(a.accountId)! } : a)));
      return prev;
    },
    onError: (_e, _ids, c) => {
      if (c?.prevAcc) qc.setQueryData(mkeys.accounts, c.prevAcc);
      if (c?.prevBal) qc.setQueryData(keys.balances, c.prevBal);
      if (c?.prevAll) qc.setQueryData(mkeys.balancesAll, c.prevAll);
    },
    onSettled: () => { void refreshAccounts(qc); },
  });
}

/** books the difference between the real balance and the computed one (in the account's own currency) */
export function useReconcile() {
  const { repos, newId } = useServices(); const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { accountId: string; actualMinor: number; note?: string; date?: string }) => repos.transactions.reconcile({ ...v, clientId: newId() }),
    onSuccess: () => { void refreshAccounts(qc); void qc.invalidateQueries({ queryKey: ['tx'] }); },
  });
}

export function useCreateAccountType() {
  const { repos, newId } = useServices(); const qc = useQueryClient();
  return useMutation<AccountTypeRow, AppError, { name: string; icon?: string }>({
    mutationFn: (v) => repos.accountTypes.create({ clientId: newId(), ...v }),
    onSuccess: (t) => { qc.setQueryData<AccountTypeRow[]>(mkeys.accountTypes, (o) => [...(o ?? []), t]); void qc.invalidateQueries({ queryKey: mkeys.accountTypes }); },
  });
}
export function useDeleteAccountType() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<void, AppError, string>({
    mutationFn: (id) => repos.accountTypes.remove(id),
    onSuccess: (_v, id) => { qc.setQueryData<AccountTypeRow[]>(mkeys.accountTypes, (o) => o?.filter((t) => t.id !== id)); void qc.invalidateQueries({ queryKey: mkeys.accountTypes }); },
  });
}

export function useSetCurrencyEnabled() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<void, AppError, { code: string; enabled: boolean }>({
    mutationFn: ({ code, enabled }) => repos.settings.setCurrencyEnabled(code, enabled),
    onSuccess: (_v, { code, enabled }) => {
      qc.setQueryData<string[]>(mkeys.enabledCurrencies, (o) => { const s = new Set(o ?? []); if (enabled) s.add(code); else s.delete(code); return [...s].sort(); });
      void qc.invalidateQueries({ queryKey: mkeys.enabledCurrencies });
    },
  });
}

export function useSetBaseCurrency() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<unknown, AppError, string>({
    mutationFn: (code) => repos.settings.update({ baseCurrency: code }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: keys.settings }); void qc.invalidateQueries({ queryKey: keys.rates }); void refreshAccounts(qc); },
  });
}

export function useSaveRate() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<unknown, AppError, ExchangeRateInput>({
    mutationFn: (v) => repos.exchangeRates.upsert(v),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: keys.rates }); },
  });
}

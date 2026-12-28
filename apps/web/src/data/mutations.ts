import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { AppError, toAppError, type UpdateTransactionPatch } from '@expense/shared';
import type { AccountBalance } from '@/api/repositories';
import type { FormCtx, Submission } from '@/features/add/formLogic';
import { savePrefs } from '@/features/prefs';
import { applyEffects, effects, matchesFilters, negate, optimisticRows, type TxFilters } from './optimistic';
import { keys } from './queries';
import { useServices } from './services';
import { useSyncOptional } from '@/sync/context';
import { offlineEditError } from '@/sync/overlay';
import { refreshAfterSync } from '@/sync/SyncProvider';
import type { TxRow } from './summary';

type Snapshot = { tx: [readonly unknown[], TxRow[] | undefined][]; bal: AccountBalance[] | undefined };

function snapshot(qc: QueryClient): Snapshot {
  return { tx: qc.getQueriesData<TxRow[]>({ queryKey: ['tx'] }), bal: qc.getQueryData<AccountBalance[]>(keys.balances) };
}
function restore(qc: QueryClient, s: Snapshot) {
  for (const [k, v] of s.tx) qc.setQueryData(k, v);
  qc.setQueryData(keys.balances, s.bal);
}
function updateLists(qc: QueryClient, fn: (rows: TxRow[], f: TxFilters) => TxRow[]) {
  for (const [key, rows] of qc.getQueriesData<TxRow[]>({ queryKey: ['tx'] })) {
    if (rows) qc.setQueryData(key, fn(rows, (key[1] ?? {}) as TxFilters));
  }
}
const sortRows = (rows: TxRow[]) => [...rows].sort((a, b) => (a.occurredOn === b.occurredOn ? 0 : a.occurredOn < b.occurredOn ? 1 : -1));
const refresh = (qc: QueryClient) => Promise.all([qc.invalidateQueries({ queryKey: ['tx'] }), qc.invalidateQueries({ queryKey: keys.balances })]);

export interface CreateVars { submission: Extract<Submission, { ok: true }>; ctx: FormCtx }

export interface FailHandler<V> { onFail?: (e: AppError, vars: V) => void }
/** `queued`: saved on the device, will reach the server when the connection allows */
export interface CreateResult { queued: boolean }
export function useCreateTransaction(h: FailHandler<CreateVars> = {}) {
  const { repos, now } = useServices(); const qc = useQueryClient(); const sync = useSyncOptional(); const engine = sync?.engine;
  return useMutation<CreateResult, AppError, CreateVars, Snapshot | undefined>({
    // offline-first: with the sync engine the write goes to the on-device queue FIRST and the screens show it through the overlay
    networkMode: 'always',
    mutationFn: async ({ submission: s, ctx }) => {
      if (!engine) { await (s.mode === 'split' ? repos.transactions.createSplit(s.input) : repos.transactions.create(s.input)); return { queued: false }; }
      const r = await engine.submit({ id: s.input.clientId, mode: s.mode, input: s.input, rows: optimisticRows(s.input, s.mode, ctx), today: ctx.today, createdAt: now().toISOString() });
      return { queued: r === 'queued' };
    },
    onMutate: async ({ submission: s, ctx }) => {
      if (engine) { savePrefs(s.remember.kind, { accountId: s.remember.accountId, categoryId: s.remember.categoryId, toAccountId: s.remember.toAccountId }); return undefined; }
      await qc.cancelQueries({ queryKey: ['tx'] }); await qc.cancelQueries({ queryKey: keys.balances });
      const snap = snapshot(qc);
      const rows = optimisticRows(s.input, s.mode, ctx);
      updateLists(qc, (list, f) => { const add = rows.filter((r) => matchesFilters(r, f)); return add.length ? sortRows([...add, ...list]) : list; });
      qc.setQueryData<AccountBalance[]>(keys.balances, (b) => (b ? applyEffects(b, rows.map((r) => effects(r, ctx.today))) : b));
      savePrefs(s.remember.kind, { accountId: s.remember.accountId, categoryId: s.remember.categoryId, toAccountId: s.remember.toAccountId });
      return snap;
    },
    onError: (e, v, snap) => { if (snap) restore(qc, snap); h.onFail?.(e, v); },
    onSettled: () => (engine ? refreshAfterSync(qc, engine) : refresh(qc)),
    retry: (n, e) => !engine && toAppError(e).retryable && n < 2,
  });
}

export interface UpdateVars { row: TxRow; patch: UpdateTransactionPatch; today: string; baseUpdate?: Partial<TxRow> }
export function useUpdateTransaction(h: FailHandler<UpdateVars> = {}) {
  const { repos } = useServices(); const qc = useQueryClient(); const sync = useSyncOptional();
  return useMutation<{ conflict: boolean }, AppError, UpdateVars, Snapshot>({
    networkMode: 'always',
    mutationFn: async ({ row, patch }) => {
      if (sync && !sync.engine.getStatus().online) throw offlineEditError();
      if (row.pending) throw new AppError('conflict', { messageAr: 'المعاملة دي لسه ماتزامنتش. استنى لحد ما تتسجّل وبعدين عدّلها.' });
      // a split payment: date / category / note are changed for ALL parts in one statement
      if (row.groupId) { await repos.transactions.updateSplitGroup(row.groupId, patch as { occurredOn?: string; categoryId?: string | null; note?: string | null }); return { conflict: false }; }
      const r = await repos.transactions.update(row.id, patch, row.version);
      return { conflict: r.conflict };
    },
    onMutate: async ({ row, today, baseUpdate }) => {
      await qc.cancelQueries({ queryKey: ['tx'] }); await qc.cancelQueries({ queryKey: keys.balances });
      const snap = snapshot(qc);
      const next: TxRow = { ...row, ...baseUpdate, pending: true };
      const sameEntry = (r: TxRow) => r.id === row.id || (!!row.groupId && r.groupId === row.groupId);
      updateLists(qc, (list, f) => {
        const inEntry = list.filter(sameEntry).map((r) => (r.id === row.id ? next : { ...r, ...baseUpdate, pending: true }));
        const without = list.filter((r) => !sameEntry(r));
        return sortRows([...inEntry.filter((r) => matchesFilters(r, f)), ...without]);
      });
      qc.setQueryData<AccountBalance[]>(keys.balances, (b) => (b ? applyEffects(b, [negate(effects(row, today)), effects(next, today)]) : b));
      return snap;
    },
    onError: (e, v, snap) => { if (snap) restore(qc, snap); h.onFail?.(e, v); },
    onSettled: () => refresh(qc),
  });
}

export function useDeleteTransaction(h: FailHandler<{ row: TxRow; today: string }> = {}) {
  const { repos } = useServices(); const qc = useQueryClient(); const sync = useSyncOptional();
  return useMutation<number, AppError, { row: TxRow; today: string }, Snapshot>({
    networkMode: 'always',
    mutationFn: async ({ row }) => {
      if (sync && !sync.engine.getStatus().online) throw offlineEditError();
      if (row.pending) throw new AppError('conflict', { messageAr: 'المعاملة دي لسه ماتزامنتش. استنى لحد ما تتسجّل وبعدين احذفها.' });
      return repos.transactions.delete(row.id);
    },
    onMutate: async ({ row, today }) => {
      await qc.cancelQueries({ queryKey: ['tx'] }); await qc.cancelQueries({ queryKey: keys.balances });
      const snap = snapshot(qc);
      // a split payment goes as a whole (the server does the same)
      const gone = (r: TxRow) => r.id === row.id || (!!row.groupId && r.groupId === row.groupId);
      const removed: TxRow[] = [];
      for (const [, rows] of snap.tx) for (const r of rows ?? []) if (gone(r) && !removed.some((x) => x.id === r.id)) removed.push(r);
      updateLists(qc, (list) => list.filter((r) => !gone(r)));
      qc.setQueryData<AccountBalance[]>(keys.balances, (b) => (b ? applyEffects(b, (removed.length ? removed : [row]).map((r) => negate(effects(r, today)))) : b));
      return snap;
    },
    onError: (e, v, snap) => { if (snap) restore(qc, snap); h.onFail?.(e, v); },
    onSettled: () => refresh(qc),
  });
}

export function useRestoreTransaction() {
  const { repos } = useServices(); const qc = useQueryClient();
  return useMutation<number, AppError, { id: string }>({
    mutationFn: ({ id }) => repos.transactions.restore(id),
    onSettled: () => refresh(qc),
  });
}

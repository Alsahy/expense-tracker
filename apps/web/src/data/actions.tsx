import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useToast } from '@/ui/toast';
import { useCreateTransaction, useDeleteTransaction, useRestoreTransaction, useUpdateTransaction, type CreateVars, type UpdateVars } from './mutations';
import type { TxRow } from './summary';

interface Actions {
  create: (v: CreateVars) => void;
  update: (v: UpdateVars) => void;
  remove: (row: TxRow, today: string) => void;
}
const Ctx = createContext<Actions | null>(null);

/** Lives as long as the app, so optimistic writes finish (and report errors / offer Undo) even after the sheet is closed. */
export function ActionsProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const restore = useRestoreTransaction();
  const fail = (what: string, retry?: () => void) => (e: { messageAr: string }) =>
    toast.show({ text: `${what}: ${e.messageAr}`, tone: 'error', ...(retry ? { action: { label: 'حاول تاني', run: retry } } : {}) }, 9000);

  const create = useCreateTransaction({ onFail: (e, v) => fail('ماتسجلتش', () => create.mutate(v))(e) });
  const update = useUpdateTransaction({ onFail: (e, v) => fail('التعديل ماتحفظش', () => update.mutate(v))(e) });
  const del = useDeleteTransaction({ onFail: (e) => fail('ماتحذفتش')(e) });

  const api = useMemo<Actions>(() => ({
    create: (v) => create.mutate(v, { onSuccess: (r) => { if (r.queued) toast.show({ text: 'اتحفظت على جهازك ✓ هتتبعت أول ما النت يرجع.', tone: 'info' }, 6000); } }),
    update: (v) => update.mutate(v, { onSuccess: (r) => { if (r.conflict) toast.show({ text: 'المعاملة دي كانت اتعدّلت من جهاز تاني قبل ما تحفظ. تعديلك هو اللي اتطبّق (آخر تعديل بيكسب). راجع القيم.', tone: 'info' }, 12000); } }),
    remove: (row, today) => del.mutate({ row, today }, {
      onSuccess: () => toast.show({ text: row.groupId ? 'اتحذفت المعاملة (كل أجزائها)' : 'اتحذفت المعاملة', tone: 'info', action: { label: 'تراجع', run: () => restore.mutate({ id: row.id }, { onError: (e) => toast.show({ text: e.messageAr, tone: 'error' }) }) } }),
    }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [create.mutate, update.mutate, del.mutate, restore.mutate, toast]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}
export function useActions(): Actions { const v = useContext(Ctx); if (!v) throw new Error('ActionsProvider missing'); return v; }

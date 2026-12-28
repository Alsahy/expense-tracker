import { useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { TxRow } from '@/data/summary';

/** true when the row being edited was changed (and re-fetched) from another device after this sheet opened */
export function useRemoteEdit(row?: TxRow): boolean {
  const qc = useQueryClient();
  const get = () => {
    if (!row) return false;
    for (const [, rows] of qc.getQueriesData<TxRow[]>({ queryKey: ['tx'] })) if (rows?.some((r) => r.id === row.id && !r.pending && r.version > row.version)) return true;
    return false;
  };
  return useSyncExternalStore((cb) => qc.getQueryCache().subscribe(cb), get);
}

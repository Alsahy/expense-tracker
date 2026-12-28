import type { Transaction } from '@/api/repositories';

export type TxRow = Transaction & { pending?: boolean };
export interface DaySummary { incomeBaseMinor: number; expenseBaseMinor: number; count: number }

/**
 * Today's totals in the base currency, computed from the rows themselves so they move instantly
 * with optimistic updates. Mirrors v_flows: savings / debts / adjustments are excluded; a transfer fee counts as an expense.
 */
export function summarize(rows: readonly TxRow[], excludedCategoryIds: ReadonlySet<string>): DaySummary {
  let income = 0, expense = 0;
  const entries = new Set<string>();
  for (const r of rows) {
    entries.add(r.groupId ?? r.id);
    if (r.kind === 'transfer') { expense += r.feeBaseMinor; continue; }
    if (r.categoryId && excludedCategoryIds.has(r.categoryId)) continue;
    if (r.kind === 'income') income += r.amountBaseMinor; else expense += r.amountBaseMinor;
  }
  return { incomeBaseMinor: income, expenseBaseMinor: expense, count: entries.size };
}

/** one visible entry per split payment */
export interface Entry { key: string; rows: TxRow[]; main: TxRow; totalBaseMinor: number }
export function groupEntries(rows: readonly TxRow[]): Entry[] {
  const m = new Map<string, TxRow[]>();
  for (const r of rows) { const k = r.groupId ?? r.id; m.set(k, [...(m.get(k) ?? []), r]); }
  return [...m.entries()].map(([key, rs]) => ({ key, rows: rs, main: rs[0]!, totalBaseMinor: rs.reduce((s, r) => s + r.amountBaseMinor, 0) }));
}

import { AppError } from '@expense/shared';
import type { AccountBalance } from '@/api/repositories';
import { applyEffects, effects, matchesFilters, type TxFilters } from '@/data/optimistic';
import type { TxRow } from '@/data/summary';
import type { QueuedOp } from './queueStore';

const sameEntry = (r: TxRow, op: QueuedOp) => r.clientId === op.id || r.id === op.id || r.groupId === op.id || op.rows.some((o) => o.id === r.id);

/** server rows + the writes still on their way (never twice: a row the server already returned wins) */
export function overlayTx(server: TxRow[], ops: readonly QueuedOp[], f: TxFilters): TxRow[] {
  const extra: TxRow[] = [];
  for (const op of ops) {
    if (server.some((r) => sameEntry(r, op))) continue;
    extra.push(...op.rows.filter((r) => matchesFilters(r, f)).map((r) => ({ ...r, pending: true })));
  }
  if (!extra.length) return server;
  return [...extra, ...server].sort((a, b) => (a.occurredOn === b.occurredOn ? 0 : a.occurredOn < b.occurredOn ? 1 : -1));
}

/** balances as the user expects them: server balance + what is still queued (a balance the server already counted is not added again) */
export function overlayBalances(server: AccountBalance[], ops: readonly QueuedOp[], serverRows: readonly TxRow[] | null = null): AccountBalance[] {
  const todo = serverRows ? ops.filter((op) => !serverRows.some((r) => sameEntry(r, op))) : ops;
  if (!todo.length) return server;
  return applyEffects(server, todo.flatMap((op) => op.rows.map((r) => effects(r, op.today))));
}

/** edits / deletes need the server (they are conflict-checked there), so offline they are refused with a clear message */
export const offlineEditError = () => new AppError('network', { messageAr: 'التعديل والحذف محتاجين نت. المعاملات الجديدة بتتسجّل أوفلاين عادي.' });

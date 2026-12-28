import {
  AppError, createSplitInputSchema, createTransactionInputSchema, reconcileSchema, updateTransactionPatchSchema,
  uuid, isoDate, type CreateSplitInput, type CreateTransactionInput, type ReconcileInput, type UpdateTransactionPatch,
  type CreateSplitData, type CreateTransactionData,
} from '@expense/shared';
import { callRpc, clampLimit, Db, guard, num, nullableNum, rateStr, str, unwrap } from './base';

export interface Transaction {
  id: string; kind: 'income' | 'expense' | 'transfer'; amountMinor: number; currencyCode: string;
  fxRateToBase: string; baseCurrencyCode: string; amountBaseMinor: number; accountId: string;
  toAccountId: string | null; toAmountMinor: number | null; feeMinor: number; feeBaseMinor: number;
  categoryId: string | null; occurredOn: string; note: string | null; groupId: string | null;
  clientId: string | null; needsReview: boolean; needsReviewReason: string | null; deletedAt: string | null;
  version: number;
}
type Row = Record<string, unknown>;

export const mapTransaction = (r: Row): Transaction => ({
  id: String(r.id), kind: r.kind as Transaction['kind'], amountMinor: num(r.amount_minor), currencyCode: String(r.currency_code),
  fxRateToBase: rateStr(r.fx_rate_to_base), baseCurrencyCode: String(r.base_currency_code), amountBaseMinor: num(r.amount_base_minor),
  accountId: String(r.account_id), toAccountId: str(r.to_account_id), toAmountMinor: nullableNum(r.to_amount_minor),
  feeMinor: num(r.fee_minor), feeBaseMinor: num(r.fee_base_minor), categoryId: str(r.category_id),
  occurredOn: String(r.occurred_on), note: str(r.note), groupId: str(r.group_id), clientId: str(r.client_id),
  needsReview: Boolean(r.needs_review), needsReviewReason: str(r.needs_review_reason), deletedAt: str(r.deleted_at),
  version: num(r.version),
});

// ---- payload builders (pure; exported so tests can feed them to the real SQL) ----
export function buildCreateTransactionPayload(v: CreateTransactionData): Record<string, unknown> {
  const p: Record<string, unknown> = {
    client_id: v.clientId, kind: v.kind, account_id: v.accountId, amount_minor: v.amountMinor,
    category_id: v.categoryId ?? null, note: v.note ?? null,
  };
  if (v.occurredOn !== undefined) p.occurred_on = v.occurredOn;
  if (v.fxRateToBase !== undefined) p.fx_rate_to_base = v.fxRateToBase;
  if (v.kind === 'transfer') {
    p.to_account_id = v.toAccountId;
    if (v.toAmountMinor !== undefined) p.to_amount_minor = v.toAmountMinor;
    if (v.feeMinor !== undefined) p.fee_minor = v.feeMinor;
  }
  return p;
}

export function buildSplitArgs(v: CreateSplitData): Record<string, unknown> {
  return {
    p_client_id: v.clientId, p_kind: v.kind, p_category_id: v.categoryId ?? null,
    p_occurred_on: v.occurredOn ?? null, p_note: v.note ?? null,
    p_parts: v.parts.map((x) => ({
      account_id: x.accountId, amount_minor: x.amountMinor,
      ...(x.fxRateToBase !== undefined ? { fx_rate_to_base: x.fxRateToBase } : {}),
    })),
    p_total_minor: v.totalMinor ?? null, p_total_base_minor: v.totalBaseMinor ?? null,
  };
}

const PATCH_KEYS: Record<string, string> = {
  accountId: 'account_id', toAccountId: 'to_account_id', amountMinor: 'amount_minor', toAmountMinor: 'to_amount_minor',
  feeMinor: 'fee_minor', categoryId: 'category_id', occurredOn: 'occurred_on', note: 'note',
  fxRateToBase: 'fx_rate_to_base', needsReview: 'needs_review',
};
export function buildUpdatePatch(v: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) if (val !== undefined && PATCH_KEYS[k]) out[PATCH_KEYS[k]!] = val;
  return out;
}

export interface TransactionFilter {
  from?: string; to?: string; accountId?: string; categoryId?: string;
  kind?: 'income' | 'expense' | 'transfer'; search?: string; needsReview?: boolean;
  limit?: number; offset?: number;
}

/** escape LIKE wildcards and the characters that would break a PostgREST filter */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[(),*]/g, ' ');

export function createTransactionsRepo(db: Db) {
  const one = (res: unknown): Transaction => mapTransaction(unwrap(res as never) as Row);

  return {
    /** income / expense / transfer (validated first; the database validates again) */
    create: (input: CreateTransactionInput): Promise<Transaction> => guard(async () => {
      const v = createTransactionInputSchema.parse(input);
      return one(await db.rpc('create_transaction', { p: buildCreateTransactionPayload(v) }));
    }),

    createTransfer: (input: Extract<CreateTransactionInput, { kind: 'transfer' }>): Promise<Transaction> => guard(async () => {
      const v = createTransactionInputSchema.parse({ ...input, kind: 'transfer' });
      return one(await db.rpc('create_transaction', { p: buildCreateTransactionPayload(v) }));
    }),

    /** ALL parts or none: one RPC call = one database transaction. group id = clientId. */
    createSplit: (input: CreateSplitInput): Promise<Transaction[]> => guard(async () => {
      // zod 3 can exhaust memory on huge arrays (GHSA-mrhx-c7xc-m3w5): refuse before parsing
      if (Array.isArray((input as { parts?: unknown }).parts) && (input as { parts: unknown[] }).parts.length > 100) {
        throw new AppError('validation', { messageAr: 'الحد الأقصى 20 جزء' });
      }
      const v = createSplitInputSchema.parse(input);
      const rows = unwrap(await db.rpc('create_split_transaction', buildSplitArgs(v) as never)) as Row[];
      return rows.map(mapTransaction);
    }),

    /** returns `conflict: true` when another device changed the row since `baseVersion` (the edit is still applied: last writer wins, caller decides what to tell the user) */
    update: (id: string, patch: UpdateTransactionPatch, baseVersion?: number): Promise<{ conflict: boolean; row: Transaction }> => guard(async () => {
      uuid.parse(id);
      const v = updateTransactionPatchSchema.parse(patch);
      const res = unwrap(await db.rpc('update_transaction', { p_id: id, p_patch: buildUpdatePatch(v), p_base_version: baseVersion ?? null } as never)) as { conflict: boolean; row: Row };
      return { conflict: Boolean(res.conflict), row: mapTransaction(res.row) };
    }),

    /** common fields (date / category / note) of every part of a split */
    updateSplitGroup: (groupId: string, patch: { occurredOn?: string; categoryId?: string | null; note?: string | null }): Promise<number> => guard(async () => {
      uuid.parse(groupId);
      const p = buildUpdatePatch(patch as Record<string, unknown>);
      if (Object.keys(p).length === 0) throw new AppError('validation', { messageAr: 'مفيش أي تعديل' });
      return (await callRpc<number>(db, 'update_split_group', { p_group_id: groupId, p_patch: p })) ?? 0;
    }),

    delete: (id: string): Promise<number> => guard(async () => (await callRpc<number>(db, 'delete_transaction', { p_id: id })) ?? 0),
    restore: (id: string): Promise<number> => guard(async () => (await callRpc<number>(db, 'restore_transaction', { p_id: id })) ?? 0),

    /** books the difference between the real and the computed balance as an adjustment */
    reconcile: (input: ReconcileInput): Promise<Transaction | null> => guard(async () => {
      const v = reconcileSchema.parse(input);
      const row = await callRpc<Row | null>(db, 'reconcile_account', {
        p_account_id: v.accountId, p_actual_minor: v.actualMinor, p_client_id: v.clientId ?? null,
        p_note: v.note ?? null, p_date: v.date ?? null,
      });
      return row && row.id ? mapTransaction(row) : null;
    }),

    list: (f: TransactionFilter = {}): Promise<Transaction[]> => guard(async () => {
      if (f.from) isoDate.parse(f.from);
      if (f.to) isoDate.parse(f.to);
      if (f.accountId) uuid.parse(f.accountId);
      let q = db.from('transactions').select('*').is('deleted_at', null);
      if (f.from) q = q.gte('occurred_on', f.from);
      if (f.to) q = q.lte('occurred_on', f.to);
      if (f.accountId) { q = q.or(`account_id.eq.${f.accountId},to_account_id.eq.${f.accountId}`); }
      if (f.categoryId) q = q.eq('category_id', f.categoryId);
      if (f.kind) q = q.eq('kind', f.kind);
      if (f.needsReview !== undefined) q = q.eq('needs_review', f.needsReview);
      if (f.search?.trim()) q = q.ilike('note', `%${escapeLike(f.search.trim())}%`);
      const limit = clampLimit(f.limit);
      const offset = Math.max(0, Math.trunc(f.offset ?? 0));
      const rows = unwrap(await q.order('occurred_on', { ascending: false }).order('created_at', { ascending: false }).range(offset, offset + limit - 1)) as Row[];
      return rows.map(mapTransaction);
    }),
  };
}
export type TransactionsRepo = ReturnType<typeof createTransactionsRepo>;

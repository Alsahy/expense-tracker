import { AppError, mapPostgrestError, toAppError, type PostgrestLikeError } from '@expense/shared';
import type { AppSupabaseClient } from '../client';

export type Db = AppSupabaseClient;

/** Unwraps a supabase `{data, error}` result; any error becomes an AppError (Arabic message). */
export function unwrap<T>(res: { data: T | null; error: PostgrestLikeError | null }): T {
  if (res.error) throw mapPostgrestError(res.error);
  if (res.data === null || res.data === undefined) throw new AppError('not_found');
  return res.data;
}
/** like unwrap but null is a valid answer */
export function unwrapOrNull<T>(res: { data: T | null; error: PostgrestLikeError | null }): T | null {
  if (res.error) throw mapPostgrestError(res.error);
  return res.data ?? null;
}

/** Stable contract with the SQL RPCs: function name -> parameter names (verified against the migrations by a test). */
export const RPC_CONTRACT = {
  create_transaction: ['p'],
  create_split_transaction: ['p_client_id', 'p_kind', 'p_category_id', 'p_occurred_on', 'p_note', 'p_parts', 'p_total_minor', 'p_total_base_minor'],
  update_transaction: ['p_id', 'p_patch', 'p_base_version'],
  update_split_group: ['p_group_id', 'p_patch'],
  delete_transaction: ['p_id'],
  restore_transaction: ['p_id'],
  reconcile_account: ['p_account_id', 'p_actual_minor', 'p_client_id', 'p_note', 'p_date'],
  upsert_exchange_rate: ['p_from', 'p_to', 'p_rate', 'p_date', 'p_source'],
  fx_recompute_candidates: ['p_from', 'p_to'],
  recompute_transaction_fx: ['p_from', 'p_to', 'p_apply'],
  merge_categories: ['p_from', 'p_into'],
  account_balances: ['p_as_of', 'p_include_inactive'],
  balance_summary: ['p_as_of'],
  balance_total_base: ['p_as_of'],
  get_fx_rate_info: ['p_from', 'p_to', 'p_date'],
  reorder_accounts: ['p_ids'],
  set_currency_enabled: ['p_code', 'p_enabled'],
  set_category_budget: ['p_category_id', 'p_amount_base_minor', 'p_alert_pct'],
  report_summary: ['p_from', 'p_to', 'p_accounts', 'p_currency'],
  report_by_category: ['p_from', 'p_to', 'p_accounts', 'p_currency'],
  report_trend: ['p_from', 'p_to', 'p_accounts', 'p_currency', 'p_bucket'],
  report_monthly: ['p_from', 'p_to', 'p_accounts', 'p_currency'],
  report_by_account: ['p_from', 'p_to', 'p_accounts', 'p_currency'],
  report_top_entries: ['p_from', 'p_to', 'p_accounts', 'p_currency', 'p_category', 'p_uncategorized', 'p_kind', 'p_sort', 'p_limit'],
  report_runway: ['p_window_days'],
  report_fx_effect: [],
  budget_status: ['p_month'],
  seed_defaults: [],
  bk_export: [],
  bk_stage_create: ['p_source'],
  bk_stage_put: ['p_stage', 'p_table', 'p_rows'],
  bk_stage_seal: ['p_stage', 'p_expected'],
  bk_preview: ['p_stage', 'p_mode'],
  bk_take_safety: [],
  bk_stage_from_safety: ['p_meta'],
  bk_apply: ['p_stage', 'p_mode', 'p_safety'],
  bk_discard: ['p_stage'],
} as const;
export type RpcName = keyof typeof RPC_CONTRACT;

export async function callRpc<T>(db: Db, name: RpcName, args?: Record<string, unknown>): Promise<T> {
  try {
    const res = await db.rpc(name, args as never);
    return unwrapOrNull(res as { data: T | null; error: PostgrestLikeError | null }) as T;
  } catch (e) { throw toAppError(e); }
}

/** run a repository call and normalise whatever is thrown */
export async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) { throw toAppError(e); }
}

export const num = (v: unknown): number => (typeof v === 'string' ? Number(v) : (v as number));
export const nullableNum = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
export const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
export const rateStr = (v: unknown): string => String(v);   // numeric(20,10): keep as string, never float

export const MAX_LIMIT = 500;
export const clampLimit = (n: number | undefined, def = 50): number => Math.min(Math.max(Math.trunc(n ?? def) || def, 1), MAX_LIMIT);

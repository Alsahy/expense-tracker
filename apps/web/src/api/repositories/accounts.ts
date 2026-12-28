import { createAccountSchema, updateAccountSchema, AppError, type CreateAccountInput, type UpdateAccountInput } from '@expense/shared';
import { callRpc, Db, guard, num, nullableNum, str, unwrap, unwrapOrNull } from './base';

export interface Account {
  id: string; name: string; type: string; typeId: string | null; currencyCode: string; openingBalanceMinor: number;
  isActive: boolean; sortOrder: number; icon: string | null; color: string | null; version: number;
}
export interface AccountBalance {
  accountId: string; name: string; type: string; currencyCode: string; isActive: boolean; sortOrder: number;
  openingBalanceMinor: number; incomeMinor: number; expenseMinor: number; transferInMinor: number;
  transferOutMinor: number; feeMinor: number; balanceMinor: number; plannedNetMinor: number; asOf: string;
}
export interface BalanceSummaryRow {
  currencyCode: string; accountsCount: number; balanceMinor: number; rateToBase: string | null;
  rateDate: string | null; balanceBaseMinor: number | null; rateMissing: boolean;
}
export interface BalanceTotal { baseCurrency: string; totalBaseMinor: number; currenciesMissing: number; oldestRateDate: string | null }

const COLUMNS = 'id,name,type,type_id,currency_code,opening_balance_minor,is_active,sort_order,icon,color,version';
type Row = Record<string, unknown>;

export const mapAccount = (r: Row): Account => ({
  id: String(r.id), name: String(r.name), type: String(r.type), typeId: str(r.type_id), currencyCode: String(r.currency_code),
  openingBalanceMinor: num(r.opening_balance_minor), isActive: Boolean(r.is_active), sortOrder: num(r.sort_order),
  icon: str(r.icon), color: str(r.color), version: num(r.version),
});
export const mapBalance = (r: Row): AccountBalance => ({
  accountId: String(r.account_id), name: String(r.name), type: String(r.type), currencyCode: String(r.currency_code),
  isActive: Boolean(r.is_active), sortOrder: num(r.sort_order), openingBalanceMinor: num(r.opening_balance_minor),
  incomeMinor: num(r.income_minor), expenseMinor: num(r.expense_minor), transferInMinor: num(r.transfer_in_minor),
  transferOutMinor: num(r.transfer_out_minor), feeMinor: num(r.fee_minor), balanceMinor: num(r.balance_minor),
  plannedNetMinor: num(r.planned_net_minor), asOf: String(r.as_of),
});

export function createAccountsRepo(db: Db) {
  return {
    list: (o: { includeInactive?: boolean } = {}): Promise<Account[]> => guard(async () => {
      let q = db.from('accounts').select(COLUMNS).is('deleted_at', null);
      if (!o.includeInactive) q = q.eq('is_active', true);
      const rows = unwrap(await q.order('sort_order', { ascending: true }).order('name', { ascending: true })) as Row[];
      return rows.map(mapAccount);
    }),

    get: (id: string): Promise<Account | null> => guard(async () => {
      const r = unwrapOrNull(await db.from('accounts').select(COLUMNS).eq('id', id).is('deleted_at', null).maybeSingle()) as Row | null;
      return r ? mapAccount(r) : null;
    }),

    create: (input: CreateAccountInput & { clientId?: string }): Promise<Account> => guard(async () => {
      const { clientId, ...rest } = input;
      const v = createAccountSchema.parse(rest);
      const row = {
        name: v.name, type: v.typeId ? 'other' : v.type, type_id: v.typeId ?? null, currency_code: v.currencyCode, opening_balance_minor: v.openingBalanceMinor,
        icon: v.icon ?? null, color: v.color ?? null, ...(clientId ? { client_id: clientId } : {}),
      };
      return mapAccount(unwrap(await db.from('accounts').insert(row).select(COLUMNS).single()) as Row);
    }),

    update: (id: string, patch: UpdateAccountInput): Promise<Account> => guard(async () => {
      const v = updateAccountSchema.parse(patch);
      const map: Record<string, string> = { name: 'name', type: 'type', typeId: 'type_id', currencyCode: 'currency_code', openingBalanceMinor: 'opening_balance_minor', icon: 'icon', color: 'color', isActive: 'is_active', sortOrder: 'sort_order' };
      const row: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) if (val !== undefined && map[k]) row[map[k]] = val;
      // a custom type is stored as type = 'other' + type_id; picking a built-in type clears type_id
      if (v.typeId) row.type = 'other';
      else if (v.type !== undefined && v.typeId === undefined) row.type_id = null;
      return mapAccount(unwrap(await db.from('accounts').update(row).eq('id', id).is('deleted_at', null).select(COLUMNS).single()) as Row);
    }),

    /** archive / re-activate (history is kept) */
    setActive: (id: string, isActive: boolean): Promise<Account> => guard(async () =>
      mapAccount(unwrap(await db.from('accounts').update({ is_active: isActive }).eq('id', id).select(COLUMNS).single()) as Row)),

    /** soft delete; the database refuses it when the account has transactions (account_has_transactions) */
    remove: (id: string): Promise<void> => guard(async () => {
      const rows = unwrap(await db.from('accounts').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null).select('id')) as Row[];
      if (rows.length === 0) throw new AppError('not_found');
    }),

    /** one atomic call; returns how many rows actually changed position */
    reorder: (orderedIds: string[]): Promise<number> => guard(async () =>
      Number((await callRpc<number>(db, 'reorder_accounts', { p_ids: orderedIds })) ?? 0)),

    /** true when ANY transaction (even a deleted one) touches the account: the UI then offers Archive instead of Delete */
    hasTransactions: (id: string): Promise<boolean> => guard(async () => {
      const rows = unwrap(await db.from('transactions').select('id').or(`account_id.eq.${id},to_account_id.eq.${id}`).limit(1)) as Row[];
      return rows.length > 0;
    }),

    balances: (o: { asOf?: string; includeInactive?: boolean } = {}): Promise<AccountBalance[]> => guard(async () => {
      const rows = await callRpc<Row[]>(db, 'account_balances', { p_as_of: o.asOf ?? null, p_include_inactive: o.includeInactive ?? false });
      return (rows ?? []).map(mapBalance);
    }),

    balanceSummary: (asOf?: string): Promise<BalanceSummaryRow[]> => guard(async () => {
      const rows = await callRpc<Row[]>(db, 'balance_summary', { p_as_of: asOf ?? null });
      return (rows ?? []).map((r) => ({
        currencyCode: String(r.currency_code), accountsCount: num(r.accounts_count), balanceMinor: num(r.balance_minor),
        rateToBase: r.rate_to_base == null ? null : String(r.rate_to_base), rateDate: str(r.rate_date),
        balanceBaseMinor: nullableNum(r.balance_base_minor), rateMissing: Boolean(r.rate_missing),
      }));
    }),

    balanceTotal: (asOf?: string): Promise<BalanceTotal | null> => guard(async () => {
      const rows = await callRpc<Row[]>(db, 'balance_total_base', { p_as_of: asOf ?? null });
      const r = rows?.[0];
      return r ? { baseCurrency: String(r.base_currency), totalBaseMinor: num(r.total_base_minor), currenciesMissing: num(r.currencies_missing), oldestRateDate: str(r.oldest_rate_date) } : null;
    }),
  };
}
export type AccountsRepo = ReturnType<typeof createAccountsRepo>;

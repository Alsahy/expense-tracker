import { describe, expect, it } from 'vitest';
import { AppError } from '@expense/shared';
import { createMockDb, fail, ok } from '../testing/mockSupabase';
import { createAccountsRepo } from './accounts';

const row = (o: Record<string, unknown> = {}) => ({
  id: 'a1', name: 'كاش', type: 'cash', type_id: null, currency_code: 'EGP', opening_balance_minor: '10000', is_active: true,
  sort_order: 0, icon: null, color: null, version: 1, ...o,
});

describe('accounts repository', () => {
  it('list: only active, not deleted, ordered; maps snake_case -> camelCase and bigint strings -> numbers', async () => {
    const m = createMockDb(); m.queue('accounts', ok([row()]));
    const list = await createAccountsRepo(m.db).list();
    expect(list).toEqual([{ id: 'a1', name: 'كاش', type: 'cash', typeId: null, currencyCode: 'EGP', openingBalanceMinor: 10000, isActive: true, sortOrder: 0, icon: null, color: null, version: 1 }]);
    const c = m.chains[0]!;
    expect(c.table).toBe('accounts');
    expect(c.has('is', ['deleted_at', null])).toBe(true);
    expect(c.has('eq', ['is_active', true])).toBe(true);
  });

  it('list with includeInactive does not filter by is_active', async () => {
    const m = createMockDb(); m.queue('accounts', ok([]));
    await createAccountsRepo(m.db).list({ includeInactive: true });
    expect(m.chains[0]!.has('eq', ['is_active', true])).toBe(false);
  });

  it('get returns null when missing', async () => {
    const m = createMockDb(); m.queue('accounts', ok(null));
    expect(await createAccountsRepo(m.db).get('x')).toBeNull();
  });

  it('create validates first (no request is sent for bad input) with an Arabic message', async () => {
    const m = createMockDb();
    const err = await createAccountsRepo(m.db).create({ name: ' ', type: 'cash', currencyCode: 'EGP' }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
    expect(err.messageAr).toBe('الاسم مطلوب');
    expect(m.chains).toHaveLength(0);
  });

  it('create sends snake_case columns and returns the saved account', async () => {
    const m = createMockDb(); m.queue('accounts', ok(row({ id: 'n1', name: 'فيزا', type: 'card', currency_code: 'USD' })));
    const a = await createAccountsRepo(m.db).create({ name: ' فيزا ', type: 'card', currencyCode: 'USD', openingBalanceMinor: 500, clientId: '00000000-0000-4000-8000-000000000001' });
    expect(a.currencyCode).toBe('USD');
    expect(m.chains[0]!.args('insert')![0]).toEqual({
      name: 'فيزا', type: 'card', type_id: null, currency_code: 'USD', opening_balance_minor: 500, icon: null, color: null,
      client_id: '00000000-0000-4000-8000-000000000001',
    });
  });

  it('duplicate name from the database -> duplicate error', async () => {
    const m = createMockDb(); m.queue('accounts', fail('duplicate key value violates unique constraint "accounts_name_uk"', '23505'));
    const err = await createAccountsRepo(m.db).create({ name: 'كاش', type: 'cash', currencyCode: 'EGP' }).catch((e) => e);
    expect(AppError.is(err, 'duplicate')).toBe(true);
  });

  it('update: currency goes to the DB (which refuses it once there are transactions)', async () => {
    const m = createMockDb(); m.queue('accounts', fail('account_currency_locked: a1'));
    const err = await createAccountsRepo(m.db).update('a1', { currencyCode: 'USD' }).catch((e) => e);
    expect(AppError.is(err, 'account_currency_locked')).toBe(true);
    expect(m.chains[0]!.args('update')![0]).toEqual({ currency_code: 'USD' });
  });

  it('custom type: stored as type=other + type_id; a built-in type clears type_id', async () => {
    const T = '00000000-0000-4000-8000-0000000000aa';
    const m = createMockDb(); m.queue('accounts', ok(row()), ok(row()), ok(row()));
    const repo = createAccountsRepo(m.db);
    await repo.create({ name: 'جمعية', type: 'other', typeId: T, currencyCode: 'EGP' });
    expect(m.chains[0]!.args('insert')![0]).toMatchObject({ type: 'other', type_id: T });
    await repo.update('a1', { typeId: T });
    expect(m.chains[1]!.args('update')![0]).toEqual({ type_id: T, type: 'other' });
    await repo.update('a1', { type: 'bank' });
    expect(m.chains[2]!.args('update')![0]).toEqual({ type: 'bank', type_id: null });
  });

  it('update maps fields to columns', async () => {
    const m = createMockDb(); m.queue('accounts', ok(row({ name: 'جديد' })));
    await createAccountsRepo(m.db).update('a1', { name: 'جديد', isActive: false, sortOrder: 3 });
    expect(m.chains[0]!.args('update')![0]).toEqual({ name: 'جديد', is_active: false, sort_order: 3 });
  });

  it('setActive archives without deleting', async () => {
    const m = createMockDb(); m.queue('accounts', ok(row({ is_active: false })));
    const a = await createAccountsRepo(m.db).setActive('a1', false);
    expect(a.isActive).toBe(false);
    expect(m.chains[0]!.args('update')![0]).toEqual({ is_active: false });
  });

  it('remove is a soft delete; the DB rule account_has_transactions is surfaced', async () => {
    const m = createMockDb(); m.queue('accounts', ok([{ id: 'a1' }]));
    await createAccountsRepo(m.db).remove('a1');
    expect(Object.keys(m.chains[0]!.args('update')![0] as object)).toEqual(['deleted_at']);

    const m2 = createMockDb(); m2.queue('accounts', fail('account_has_transactions: a1'));
    const err = await createAccountsRepo(m2.db).remove('a1').catch((e) => e);
    expect(AppError.is(err, 'account_has_transactions')).toBe(true);
    expect(err.messageAr).toMatch(/عليه معاملات/);
  });

  it('remove of a missing account -> not_found', async () => {
    const m = createMockDb(); m.queue('accounts', ok([]));
    expect(AppError.is(await createAccountsRepo(m.db).remove('zz').catch((e) => e), 'not_found')).toBe(true);
  });

  it('reorder is ONE atomic RPC call (no N separate updates)', async () => {
    const m = createMockDb(); m.onRpc('reorder_accounts', ok(2));
    expect(await createAccountsRepo(m.db).reorder(['b', 'a'])).toBe(2);
    expect(m.lastRpc('reorder_accounts')!.args).toEqual({ p_ids: ['b', 'a'] });
    expect(m.chains).toHaveLength(0);
  });

  it('hasTransactions looks at both sides of a transfer', async () => {
    const m = createMockDb(); m.queue('transactions', ok([{ id: 't' }]), ok([]));
    const repo = createAccountsRepo(m.db);
    expect(await repo.hasTransactions('a1')).toBe(true);
    expect(await repo.hasTransactions('a2')).toBe(false);
    expect(m.chains[0]!.args('or')![0]).toBe('account_id.eq.a1,to_account_id.eq.a1');
  });

  it('balances calls the RPC and maps the result', async () => {
    const m = createMockDb();
    m.onRpc('account_balances', ok([{ account_id: 'a1', name: 'كاش', type: 'cash', currency_code: 'EGP', is_active: true, sort_order: 0,
      opening_balance_minor: 0, income_minor: '500', expense_minor: '200', transfer_in_minor: 0, transfer_out_minor: 0, fee_minor: 0,
      balance_minor: '300', planned_net_minor: 0, as_of: '2026-11-28' }]));
    const [b] = await createAccountsRepo(m.db).balances({ asOf: '2026-11-28' });
    expect(b!.balanceMinor).toBe(300);
    expect(m.lastRpc('account_balances')!.args).toEqual({ p_as_of: '2026-11-28', p_include_inactive: false });
  });

  it('balanceSummary keeps rate as string and flags missing rates', async () => {
    const m = createMockDb();
    m.onRpc('balance_summary', ok([
      { currency_code: 'USD', accounts_count: 1, balance_minor: '100', rate_to_base: '50.5000000000', rate_date: '2026-11-28', balance_base_minor: '5050', rate_missing: false },
      { currency_code: 'SAR', accounts_count: 1, balance_minor: '100', rate_to_base: null, rate_date: null, balance_base_minor: null, rate_missing: true },
    ]));
    const rows = await createAccountsRepo(m.db).balanceSummary();
    expect(rows[0]).toMatchObject({ rateToBase: '50.5000000000', balanceBaseMinor: 5050, rateMissing: false });
    expect(rows[1]).toMatchObject({ rateToBase: null, balanceBaseMinor: null, rateMissing: true });
  });

  it('balanceTotal', async () => {
    const m = createMockDb();
    m.onRpc('balance_total_base', ok([{ base_currency: 'EGP', total_base_minor: '123456', currencies_missing: 1, oldest_rate_date: '2026-11-20' }]));
    expect(await createAccountsRepo(m.db).balanceTotal()).toEqual({ baseCurrency: 'EGP', totalBaseMinor: 123456, currenciesMissing: 1, oldestRateDate: '2026-11-20' });
  });

  it('network failure -> retryable network error in Arabic', async () => {
    const m = createMockDb(); m.queue('accounts', fail('TypeError: Failed to fetch'));
    const err = await createAccountsRepo(m.db).list().catch((e) => e);
    expect(AppError.is(err, 'network')).toBe(true);
    expect(err.retryable).toBe(true);
  });
});

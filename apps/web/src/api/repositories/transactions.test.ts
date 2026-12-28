import { describe, expect, it } from 'vitest';
import { AppError } from '@expense/shared';
import { createMockDb, fail, ok } from '../testing/mockSupabase';
import { buildCreateTransactionPayload, buildSplitArgs, buildUpdatePatch, createTransactionsRepo, escapeLike } from './transactions';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const txRow = (o: Record<string, unknown> = {}) => ({
  id: id(50), kind: 'expense', amount_minor: '1000', currency_code: 'EGP', fx_rate_to_base: '1.0000000000', base_currency_code: 'EGP',
  amount_base_minor: '1000', account_id: id(1), to_account_id: null, to_amount_minor: null, fee_minor: 0, fee_base_minor: 0,
  category_id: null, occurred_on: '2026-11-28', note: null, group_id: null, client_id: id(100), needs_review: false,
  needs_review_reason: null, deleted_at: null, version: 1, ...o,
});
const expense = { kind: 'expense' as const, clientId: id(100), accountId: id(1), amountMinor: 1000 };

describe('transactions: create', () => {
  it('validates before sending (amount must be positive)', async () => {
    const m = createMockDb();
    const err = await createTransactionsRepo(m.db).create({ ...expense, amountMinor: 0 }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
    expect(err.messageAr).toBe('المبلغ لازم يكون أكبر من صفر');
    expect(m.rpcCalls).toHaveLength(0);
  });

  it('sends snake_case payload via create_transaction and maps the row (rate stays a string)', async () => {
    const m = createMockDb(); m.onRpc('create_transaction', ok(txRow({ fx_rate_to_base: '50.2500000000' })));
    const t = await createTransactionsRepo(m.db).create({ ...expense, categoryId: id(9), note: ' غدا ', occurredOn: '2026-11-28' });
    expect(m.lastRpc('create_transaction')!.args).toEqual({ p: {
      client_id: id(100), kind: 'expense', account_id: id(1), amount_minor: 1000, category_id: id(9), note: 'غدا', occurred_on: '2026-11-28',
    } });
    expect(t.fxRateToBase).toBe('50.2500000000');
    expect(t.amountMinor).toBe(1000);
  });

  it('omitted date/rate are omitted (server fills them), not sent as null', () => {
    const p = buildCreateTransactionPayload({ ...expense } as never);
    expect('occurred_on' in p).toBe(false);
    expect('fx_rate_to_base' in p).toBe(false);
  });

  it('transfer: payload carries destination, received amount and fee', async () => {
    const m = createMockDb(); m.onRpc('create_transaction', ok(txRow({ kind: 'transfer', to_account_id: id(2), to_amount_minor: 1000 })));
    await createTransactionsRepo(m.db).createTransfer({ kind: 'transfer', clientId: id(101), accountId: id(1), toAccountId: id(2), amountMinor: 1000, toAmountMinor: 1000, feeMinor: 25 });
    expect((m.lastRpc('create_transaction')!.args as { p: Record<string, unknown> }).p).toMatchObject({ kind: 'transfer', to_account_id: id(2), to_amount_minor: 1000, fee_minor: 25 });
  });

  it('transfer to the same account is rejected locally', async () => {
    const m = createMockDb();
    const err = await createTransactionsRepo(m.db).createTransfer({ kind: 'transfer', clientId: id(101), accountId: id(1), toAccountId: id(1), amountMinor: 5 }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
    expect(m.rpcCalls).toHaveLength(0);
  });

  it.each([
    ['fx_rate_missing: USD->EGP', 'fx_rate_missing'],
    ['currency_mismatch: x', 'currency_mismatch'],
    ['to_amount_required: x', 'to_amount_required'],
    ['account_not_found: x', 'account_not_found'],
  ])('database rule %s is mapped', async (msg, code) => {
    const m = createMockDb(); m.onRpc('create_transaction', fail(msg, 'P0001'));
    const err = await createTransactionsRepo(m.db).create(expense).catch((e) => e);
    expect(AppError.is(err, code as never)).toBe(true);
    expect(err.messageAr.length).toBeGreaterThan(5);
  });

  it('offline -> retryable network error', async () => {
    const m = createMockDb(); m.onRpc('create_transaction', fail('TypeError: Failed to fetch'));
    const err = await createTransactionsRepo(m.db).create(expense).catch((e) => e);
    expect(err.code).toBe('network'); expect(err.retryable).toBe(true);
  });
});

describe('transactions: atomic split', () => {
  const split = { clientId: id(200), kind: 'expense' as const, categoryId: id(9), occurredOn: '2026-11-28',
    parts: [{ accountId: id(1), amountMinor: 30000 }, { accountId: id(2), amountMinor: 20000 }], totalMinor: 50000 };

  it('is ONE rpc call carrying every part (all or nothing), group_id = clientId', async () => {
    const m = createMockDb();
    m.onRpc('create_split_transaction', ok([txRow({ group_id: id(200), amount_minor: 30000 }), txRow({ id: id(51), group_id: id(200), amount_minor: 20000 })]));
    const rows = await createTransactionsRepo(m.db).createSplit(split);
    expect(m.rpcCalls).toHaveLength(1);
    expect(m.lastRpc()!.args).toEqual({
      p_client_id: id(200), p_kind: 'expense', p_category_id: id(9), p_occurred_on: '2026-11-28', p_note: null,
      p_parts: [{ account_id: id(1), amount_minor: 30000 }, { account_id: id(2), amount_minor: 20000 }],
      p_total_minor: 50000, p_total_base_minor: null,
    });
    expect(rows.map((r) => r.groupId)).toEqual([id(200), id(200)]);
  });

  it('a failure inserts nothing: error propagates, no per-part fallback calls', async () => {
    const m = createMockDb(); m.onRpc('create_split_transaction', fail('split_total_mismatch: 49999 vs 50000', 'P0001'));
    const err = await createTransactionsRepo(m.db).createSplit(split).catch((e) => e);
    expect(AppError.is(err, 'split_total_mismatch')).toBe(true);
    expect(m.rpcCalls).toHaveLength(1);
    expect(m.chains).toHaveLength(0);
  });

  it('an absurdly large parts array is refused before validation', async () => {
    const m = createMockDb();
    const parts = Array.from({ length: 100_000 }, () => ({ accountId: id(1), amountMinor: 1 }));
    const err = await createTransactionsRepo(m.db).createSplit({ ...split, parts }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
    expect(m.rpcCalls).toHaveLength(0);
  });

  it('wrong total is rejected before any request is sent', async () => {
    const m = createMockDb();
    const err = await createTransactionsRepo(m.db).createSplit({ ...split, totalMinor: 0 }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
    expect(m.rpcCalls).toHaveLength(0);
  });

  it('parts with their own rates are forwarded for base-currency comparison', () => {
    const args = buildSplitArgs({ ...split, parts: [{ accountId: id(1), amountMinor: 10000 }, { accountId: id(3), amountMinor: 100, fxRateToBase: '60' }], totalMinor: undefined, totalBaseMinor: 16000 } as never);
    expect(args.p_parts).toEqual([{ account_id: id(1), amount_minor: 10000 }, { account_id: id(3), amount_minor: 100, fx_rate_to_base: '60' }]);
    expect(args.p_total_base_minor).toBe(16000);
  });
});

describe('transactions: update / delete / restore / reconcile', () => {
  it('update sends only present keys; null clears; returns conflict flag', async () => {
    const m = createMockDb(); m.onRpc('update_transaction', ok({ conflict: true, row: txRow({ version: 3 }) }));
    const r = await createTransactionsRepo(m.db).update(id(50), { note: null, amountMinor: 700 }, 2);
    expect(m.lastRpc()!.args).toEqual({ p_id: id(50), p_patch: { note: null, amount_minor: 700 }, p_base_version: 2 });
    expect(r.conflict).toBe(true); expect(r.row.version).toBe(3);
  });

  it('update rejects empty/forbidden patches locally', async () => {
    const m = createMockDb(); const repo = createTransactionsRepo(m.db);
    expect(AppError.is(await repo.update(id(50), {}).catch((e) => e), 'validation')).toBe(true);
    expect(AppError.is(await repo.update(id(50), { currencyCode: 'USD' } as never).catch((e) => e), 'validation')).toBe(true);
    expect(AppError.is(await repo.update('not-a-uuid', { note: 'x' }).catch((e) => e), 'validation')).toBe(true);
    expect(m.rpcCalls).toHaveLength(0);
  });

  it('buildUpdatePatch maps names and drops undefined', () => {
    expect(buildUpdatePatch({ categoryId: null, occurredOn: '2026-11-01', fxRateToBase: '52', needsReview: false, note: undefined }))
      .toEqual({ category_id: null, occurred_on: '2026-11-01', fx_rate_to_base: '52', needs_review: false });
  });

  it('updateSplitGroup / delete / restore return affected rows', async () => {
    const m = createMockDb();
    m.onRpc('update_split_group', ok(2)); m.onRpc('delete_transaction', ok(2)); m.onRpc('restore_transaction', ok(2));
    const repo = createTransactionsRepo(m.db);
    expect(await repo.updateSplitGroup(id(200), { note: 'x', occurredOn: '2026-11-01' })).toBe(2);
    expect(m.lastRpc('update_split_group')!.args).toEqual({ p_group_id: id(200), p_patch: { note: 'x', occurred_on: '2026-11-01' } });
    expect(await repo.delete(id(50))).toBe(2);
    expect(await repo.restore(id(50))).toBe(2);
  });

  it('delete / restore of an unknown id is idempotent (the DB returns 0 rows)', async () => {
    const m = createMockDb(); m.onRpc('delete_transaction', ok(0)); m.onRpc('restore_transaction', ok(null));
    expect(await createTransactionsRepo(m.db).delete(id(1))).toBe(0);
    expect(await createTransactionsRepo(m.db).restore(id(1))).toBe(0);
  });

  it('reconcile returns the adjustment, or null when nothing differs', async () => {
    const m = createMockDb(); m.onRpc('reconcile_account', ok(txRow({ kind: 'expense' })));
    const t = await createTransactionsRepo(m.db).reconcile({ accountId: id(1), actualMinor: 4000, note: 'جرد' });
    expect(t).not.toBeNull();
    expect(m.lastRpc()!.args).toEqual({ p_account_id: id(1), p_actual_minor: 4000, p_client_id: null, p_note: 'جرد', p_date: null });
    m.onRpc('reconcile_account', ok(null));
    expect(await createTransactionsRepo(m.db).reconcile({ accountId: id(1), actualMinor: 4000 })).toBeNull();
  });
});

describe('transactions: list', () => {
  it('applies filters and caps the page size at 500', async () => {
    const m = createMockDb(); m.queue('transactions', ok([txRow()]));
    const rows = await createTransactionsRepo(m.db).list({ from: '2026-11-01', to: '2026-11-30', categoryId: id(9), kind: 'expense', needsReview: false, limit: 99999 });
    expect(rows).toHaveLength(1);
    const c = m.chains[0]!;
    expect(c.has('is', ['deleted_at', null])).toBe(true);
    expect(c.has('gte', ['occurred_on', '2026-11-01'])).toBe(true);
    expect(c.has('lte', ['occurred_on', '2026-11-30'])).toBe(true);
    expect(c.has('eq', ['kind', 'expense'])).toBe(true);
    expect(c.args('range')).toEqual([0, 499]);
  });

  it('default page is 50; offset is honoured', async () => {
    const m = createMockDb(); m.queue('transactions', ok([]));
    await createTransactionsRepo(m.db).list({ offset: 100 });
    expect(m.chains[0]!.args('range')).toEqual([100, 149]);
  });

  it('account filter matches source OR destination of transfers', async () => {
    const m = createMockDb(); m.queue('transactions', ok([]));
    await createTransactionsRepo(m.db).list({ accountId: id(1) });
    expect(m.chains[0]!.args('or')).toEqual([`account_id.eq.${id(1)},to_account_id.eq.${id(1)}`]);
  });

  it('a malicious accountId cannot inject filter syntax', async () => {
    const m = createMockDb();
    const err = await createTransactionsRepo(m.db).list({ accountId: 'x,deleted_at.is.null' }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
    expect(m.chains).toHaveLength(0);
  });

  it('search escapes LIKE wildcards', async () => {
    const m = createMockDb(); m.queue('transactions', ok([]));
    await createTransactionsRepo(m.db).list({ search: '50%_off' });
    expect(m.chains[0]!.args('ilike')).toEqual(['note', '%50\\%\\_off%']);
    expect(escapeLike('a(b),c*')).toBe('a b  c ');
  });

  it('bad dates are rejected', async () => {
    const m = createMockDb();
    expect(AppError.is(await createTransactionsRepo(m.db).list({ from: '2026-02-30' }).catch((e) => e), 'validation')).toBe(true);
  });
});

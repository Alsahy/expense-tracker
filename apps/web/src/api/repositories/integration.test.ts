// What the repositories SEND is executed by the REAL SQL (migrations on PGlite).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AppError } from '@expense/shared';
import { createPgliteDb } from '../testing/pgliteDb';
import { createAccountsRepo } from './accounts';
import { createExchangeRatesRepo } from './exchangeRates';
import { createTransactionsRepo } from './transactions';

type Ctx = Awaited<ReturnType<typeof createPgliteDb>>;
let c: Ctx, user: string;
let cash: string, wallet: string, visa: string, usd: string, food: string;
const idOf = async (name: string) => (await c.pg.query<{ id: string }>(`select id from accounts where user_id=$1 and name=$2 and deleted_at is null`, [user, name])).rows[0]!.id;

beforeAll(async () => {
  c = await createPgliteDb();
  user = await c.newUser('it@test');
  await c.loginAs(user);
  cash = await idOf('كاش'); wallet = await idOf('محفظة موبايل'); visa = await idOf('فيزا');
  food = (await c.pg.query<{ id: string }>(`select id from categories where user_id=$1 and system_key='food'`, [user])).rows[0]!.id;
  await c.asSuper(async () => { await c.pg.query(`insert into accounts (user_id,name,type,currency_code) values ($1,'دولار','card','USD')`, [user]); });
  usd = await idOf('دولار');
}, 60_000);
afterAll(async () => { await c.pg.close(); });

const bal = async (id: string) => Number((await createAccountsRepo(c.db).balances({ includeInactive: true })).find((b) => b.accountId === id)!.balanceMinor);

describe('repositories against the real SQL', () => {
  it('income + expense change the balance; the same clientId is idempotent', async () => {
    const tx = createTransactionsRepo(c.db);
    const cid = randomUUID();
    await tx.create({ kind: 'income', clientId: randomUUID(), accountId: cash, amountMinor: 100000 });
    const a = await tx.create({ kind: 'expense', clientId: cid, accountId: cash, amountMinor: 25050, categoryId: food, note: 'غدا' });
    const b = await tx.create({ kind: 'expense', clientId: cid, accountId: cash, amountMinor: 25050, categoryId: food, note: 'غدا' });
    expect(b.id).toBe(a.id);
    expect(a.amountBaseMinor).toBe(25050);
    expect(await bal(cash)).toBe(100000 - 25050);
  });

  it('missing FX rate is rejected by the DB with a mapped Arabic error, then works once the rate is saved', async () => {
    const tx = createTransactionsRepo(c.db);
    const err = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: usd, amountMinor: 1000 }).catch((e) => e);
    expect(AppError.is(err, 'fx_rate_missing')).toBe(true);
    expect(err.messageAr).toMatch(/سعر/);
    await createExchangeRatesRepo(c.db).upsert({ from: 'USD', to: 'EGP', rate: '50.25' });
    const ok = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: usd, amountMinor: 1000 });
    expect(ok.amountBaseMinor).toBe(50250);              // $10.00 x 50.25 = 502.50 EGP
    expect(ok.fxRateToBase).toMatch(/^50\.25/);
    expect((await createExchangeRatesRepo(c.db).lookup('USD', 'EGP'))!.rate).toBe('50.25');
    expect((await createExchangeRatesRepo(c.db).lookup('EGP', 'USD'))!.isInverse).toBe(true);
  });

  it('a historical transaction keeps its rate when a new rate arrives (no silent re-valuation)', async () => {
    const tx = createTransactionsRepo(c.db); const rates = createExchangeRatesRepo(c.db);
    const t = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: usd, amountMinor: 2000 });
    await c.asSuper(async () => { await c.pg.query(`update exchange_rates set effective_date = effective_date - 3 where user_id=$1`, [user]); });
    await rates.upsert({ from: 'USD', to: 'EGP', rate: '60' });
    const row = (await c.pg.query<{ amount_base_minor: string }>(`select amount_base_minor from transactions where id=$1`, [t.id])).rows[0]!;
    expect(Number(row.amount_base_minor)).toBe(100500);   // still 2000 x 50.25
    const preview = await rates.recompute('2026-01-01', '2030-01-01', false);
    expect(preview.txCount).toBeGreaterThan(0);
  });

  it('transfer between currencies requires to_amount_minor (rejected locally AND by the DB)', async () => {
    const tx = createTransactionsRepo(c.db);
    const err = await tx.createTransfer({ kind: 'transfer', clientId: randomUUID(), accountId: usd, toAccountId: cash, amountMinor: 1000 }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(false);          // shape is valid; needs account context
    expect(AppError.is(err, 'to_amount_required')).toBe(true);   // the DB enforces it
    const before = [await bal(usd), await bal(cash)];
    await tx.createTransfer({ kind: 'transfer', clientId: randomUUID(), accountId: usd, toAccountId: cash, amountMinor: 1000, toAmountMinor: 50000, feeMinor: 0 });
    expect([await bal(usd), await bal(cash)]).toEqual([before[0]! - 1000, before[1]! + 50000]);
  });

  it('split: all parts are saved with one group_id and the total is exact', async () => {
    const tx = createTransactionsRepo(c.db); const gid = randomUUID();
    const before = [await bal(cash), await bal(wallet)];
    const rows = await tx.createSplit({ clientId: gid, kind: 'expense', categoryId: food, occurredOn: undefined,
      parts: [{ accountId: cash, amountMinor: 30000 }, { accountId: wallet, amountMinor: 20000 }], totalMinor: 50000 });
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.groupId))).toEqual(new Set([gid]));
    expect([await bal(cash), await bal(wallet)]).toEqual([before[0]! - 30000, before[1]! - 20000]);
  });

  it('split: a wrong total is rejected by the DB and NOTHING is saved (atomic)', async () => {
    const tx = createTransactionsRepo(c.db); const gid = randomUUID();
    const before = [await bal(cash), await bal(wallet)];
    const err = await tx.createSplit({ clientId: gid, kind: 'expense', categoryId: food,
      parts: [{ accountId: cash, amountMinor: 30000 }, { accountId: wallet, amountMinor: 20000 }], totalMinor: 49999 }).catch((e) => e);
    expect(AppError.is(err, 'split_total_mismatch')).toBe(true);
    expect((await c.pg.query(`select 1 from transactions where group_id=$1`, [gid])).rows).toHaveLength(0);
    expect([await bal(cash), await bal(wallet)]).toEqual(before);
  });

  it('split: a failing LAST part rolls back the earlier parts', async () => {
    const tx = createTransactionsRepo(c.db); const gid = randomUUID();
    const before = await bal(cash);
    const err = await tx.createSplit({ clientId: gid, kind: 'expense', categoryId: food,
      parts: [{ accountId: cash, amountMinor: 100 }, { accountId: randomUUID(), amountMinor: 100 }], totalMinor: 200 }).catch((e) => e);
    expect(AppError.is(err, 'account_not_found')).toBe(true);
    expect((await c.pg.query(`select 1 from transactions where group_id=$1`, [gid])).rows).toHaveLength(0);
    expect(await bal(cash)).toBe(before);
  });

  it('split across currencies: compared in base currency', async () => {
    const tx = createTransactionsRepo(c.db);
    // 100.00 EGP + $2.00 x 50.25 = 100.50  => 200.50 EGP
    const rows = await tx.createSplit({ clientId: randomUUID(), kind: 'expense', categoryId: food,
      parts: [{ accountId: cash, amountMinor: 10000 }, { accountId: usd, amountMinor: 200, fxRateToBase: '50.25' }], totalBaseMinor: 20050 });
    expect(rows.map((r) => r.amountBaseMinor).sort((a, b) => a - b)).toEqual([10000, 10050]);
  });

  it('update returns the conflict flag; delete/restore are group-aware', async () => {
    const tx = createTransactionsRepo(c.db);
    const t = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: cash, amountMinor: 500 });
    const r1 = await tx.update(t.id, { amountMinor: 700 }, t.version);
    expect(r1.conflict).toBe(false); expect(r1.row.amountMinor).toBe(700);
    const r2 = await tx.update(t.id, { note: 'x' }, t.version);   // stale version
    expect(r2.conflict).toBe(true);
    const g = randomUUID();
    await tx.createSplit({ clientId: g, kind: 'expense', categoryId: food, parts: [{ accountId: cash, amountMinor: 10 }, { accountId: wallet, amountMinor: 10 }], totalMinor: 20 });
    const first = (await c.pg.query<{ id: string }>(`select id from transactions where group_id=$1 limit 1`, [g])).rows[0]!.id;
    expect(await tx.delete(first)).toBe(2);
    expect(await tx.restore(first)).toBe(2);
    expect(await tx.delete(randomUUID())).toBe(0);          // idempotent: nothing to delete is not an error
  });

  it('reconcile books the difference as an adjustment', async () => {
    const tx = createTransactionsRepo(c.db);
    const cur = await bal(wallet);
    const adj = await tx.reconcile({ accountId: wallet, actualMinor: cur + 777, note: 'جرد' });
    expect(adj!.kind).toBe('income'); expect(adj!.amountMinor).toBe(777);
    expect(await bal(wallet)).toBe(cur + 777);
    expect(await tx.reconcile({ accountId: wallet, actualMinor: cur + 777 })).toBeNull();
  });

  it('summary reports missing rates instead of guessing', async () => {
    await c.asSuper(async () => { await c.pg.query(`insert into accounts (user_id,name,type,currency_code,opening_balance_minor) values ($1,'ريال','cash','SAR',1000)`, [user]); });
    const rows = await createAccountsRepo(c.db).balanceSummary();
    const sar = rows.find((r) => r.currencyCode === 'SAR')!;
    expect(sar.rateMissing).toBe(true); expect(sar.balanceBaseMinor).toBeNull();
    expect((await createAccountsRepo(c.db).balanceTotal())!.currenciesMissing).toBe(1);
  });

  it('visa account exists in seed (sanity)', () => { expect(visa).toBeTruthy(); });
});

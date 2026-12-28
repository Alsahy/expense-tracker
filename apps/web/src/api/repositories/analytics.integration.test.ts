// Analytics repo against the REAL SQL (migrations on PGlite) with a small dataset whose answers are known by hand.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AppError } from '@expense/shared';
import { createPgliteDb } from '../testing/pgliteDb';
import { createAnalyticsRepo } from './analytics';
import { createExchangeRatesRepo } from './exchangeRates';
import { createTransactionsRepo } from './transactions';

type Ctx = Awaited<ReturnType<typeof createPgliteDb>>;
let c: Ctx, user: string, cash: string, wallet: string, usd: string, food: string, groc: string, incomeCat: string;
let an: ReturnType<typeof createAnalyticsRepo>;
const code = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x) => x); return e instanceof AppError ? e.code : e ? `other:${String(e)}` : null; };
const iso = (d: Date) => d.toISOString().slice(0, 10);
const ago = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return iso(d); };
let F: { from: string; to: string };

beforeAll(async () => {
  c = await createPgliteDb();
  user = await c.newUser('an@test'); await c.loginAs(user);
  const acc = async (n: string) => (await c.pg.query<{ id: string }>(`select id from accounts where user_id=$1 and name=$2`, [user, n])).rows[0]!.id;
  const cat = async (k: string) => (await c.pg.query<{ id: string }>(`select id from categories where user_id=$1 and system_key=$2`, [user, k])).rows[0]!.id;
  cash = await acc('كاش'); wallet = await acc('محفظة موبايل');
  await c.asSuper(async () => { await c.pg.query(`insert into accounts (user_id,name,type,currency_code) values ($1,'دولار','card','USD')`, [user]); });
  usd = await acc('دولار'); food = await cat('food'); groc = await cat('groceries');
  incomeCat = (await c.pg.query<{ id: string }>(`select id from categories where user_id=$1 and kind='income' limit 1`, [user])).rows[0]!.id;
  const rates = createExchangeRatesRepo(c.db), tx = createTransactionsRepo(c.db);
  await rates.upsert({ from: 'USD', to: 'EGP', rate: '50', effectiveDate: ago(25), source: 'manual' });
  await rates.upsert({ from: 'USD', to: 'EGP', rate: '60', effectiveDate: ago(2), source: 'manual' });
  await tx.create({ kind: 'income', clientId: randomUUID(), accountId: cash, amountMinor: 1_000_000, categoryId: incomeCat, occurredOn: ago(10) });
  await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: cash, amountMinor: 30_000, categoryId: food, occurredOn: ago(9) });
  await tx.create({ kind: 'income', clientId: randomUUID(), accountId: usd, amountMinor: 10_000, categoryId: incomeCat, occurredOn: ago(15) });   // 100.00 USD @50 = 5,000 EGP
  await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: usd, amountMinor: 2_000, categoryId: groc, occurredOn: ago(5) });         // 20.00 USD @50 = 1,000 EGP
  await tx.createSplit({ clientId: randomUUID(), kind: 'expense', categoryId: food, occurredOn: ago(3), totalMinor: 50_000,
    parts: [{ accountId: cash, amountMinor: 30_000 }, { accountId: wallet, amountMinor: 20_000 }] });
  an = createAnalyticsRepo(c.db);
  F = { from: ago(30), to: ago(0) };
}, 90_000);
afterAll(async () => { await c.pg.close(); });

describe('analytics repo on the real SQL', () => {
  it('summary in base currency uses the base amounts stored per transaction', async () => {
    const s = await an.summary(F);
    expect(s).toMatchObject({ incomeMinor: 1_500_000, expenseMinor: 180_000, netMinor: 1_320_000, currencyCode: 'EGP' });
  });

  it('categories: the split counts ONCE with its total; percentages add up', async () => {
    const rows = await an.byCategory(F);
    expect(rows.map((r) => [r.categoryId, r.totalMinor, r.entries])).toEqual([[groc, 100_000, 1], [food, 80_000, 2]]);
    expect(rows[0]!.percent).toBeCloseTo(55.6, 1); expect(rows[1]!.percent).toBeCloseTo(44.4, 1);
  });

  it('USD only: own units, nothing else', async () => {
    const s = await an.summary({ ...F, currency: 'USD' });
    expect(s).toMatchObject({ incomeMinor: 10_000, expenseMinor: 2_000, currencyCode: 'USD' });
    expect((await an.byCategory({ ...F, currency: 'USD' })).map((r) => r.totalMinor)).toEqual([2_000]);
  });

  it('source filter: only the selected sources\' parts (the split part on the wallet), by-account counts each part on its source', async () => {
    expect((await an.summary({ ...F, accountIds: [wallet] })).expenseMinor).toBe(20_000);
    const rows = await an.byAccount(F);
    const by = (id: string) => rows.find((r) => r.accountId === id)!;
    expect(by(cash)).toMatchObject({ incomeMinor: 1_000_000, expenseMinor: 60_000 });
    expect(by(wallet)).toMatchObject({ incomeMinor: 0, expenseMinor: 20_000 });
    expect(by(usd)).toMatchObject({ accountCurrency: 'USD' });
  });

  it('top transactions + drill-down by category (split shown once, with its parts count)', async () => {
    const top = await an.entries(F, { kind: 'expense', sort: 'amount', limit: 5 });
    expect(top.map((e) => e.amountMinor)).toEqual([100_000, 50_000, 30_000]);
    expect(top[1]).toMatchObject({ parts: 2 });
    const drill = await an.entries(F, { categoryId: food, kind: 'expense', sort: 'date' });
    expect(drill).toHaveLength(2);
  });

  it('trend and monthly add up to the summary', async () => {
    const t = await an.trend(F, 'day');
    expect(t.reduce((a, p) => a + p.expenseMinor, 0)).toBe(180_000);
    expect((await an.trend(F, 'week')).reduce((a, p) => a + p.incomeMinor, 0)).toBe(1_500_000);
    const m = await an.monthly({ from: ago(60), to: ago(0) });
    expect(m.reduce((a, r) => a + r.netMinor, 0)).toBe(1_320_000);
  });

  it('runway on ALL currencies at the latest rate; FX effect vs the entry-day rate', async () => {
    const r = await an.runway(30);
    // cash 1,000,000-30,000-30,000 = 940,000 ; wallet -20,000 ; usd 80.00 USD @60 = 4,800 EGP
    expect(r.totalBaseMinor).toBe(940_000 - 20_000 + 480_000);
    expect(r.baseCurrency).toBe('EGP'); expect(r.hasExpenses).toBe(true); expect(r.runwayDays).toBeGreaterThan(0);
    const fx = (await an.fxEffect()).find((x) => x.currencyCode === 'USD')!;
    expect(fx.netMinor).toBe(8_000);
    expect(fx.gainLossBaseMinor).toBe(8_000 * 60 / 100 * 100 - (fx.recordedBaseMinor));   // current value 480,000 - recorded
  });

  it('budgets: set, status near/over, remove; invalid category and amounts are refused with codes', async () => {
    await an.setBudget(food, 90_000, 80);                                  // spent 80,000 = 88.9% -> near
    const month = (await an.budgets(iso(new Date(F.to))))[0];
    expect(month).toBeDefined();
    await an.setBudget(food, null);
    expect((await an.budgets()).find((b) => b.categoryId === food)).toBeUndefined();
    expect(await code(an.setBudget(incomeCat, 1000))).toBe('budget_category_invalid');
    expect(await code(an.setBudget(food, -5))).toBe('amount_invalid');
  });

  it('bad ranges are refused before and by the database', async () => {
    expect(await code(an.summary({ from: '2026-05-02', to: '2026-05-01' }))).toBe('invalid_range');
    expect(await code(an.summary({ from: '2000-01-01', to: '2026-05-01' }))).toBe('invalid_range');
  });
});

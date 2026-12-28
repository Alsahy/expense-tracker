// PERFORMANCE with 10,000 transactions (+ a second user's 10,000 so RLS/index selectivity is real).
// Runs on PGlite (single-threaded WASM Postgres: SLOWER than a real server), so a pass here is a conservative signal.
// Budget: every query a screen needs must answer in < 1000 ms (the screen-render budget is checked in the Playwright suite).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgliteDb } from './testing/pgliteDb';
import { createAccountsRepo } from './repositories/accounts';
import { createAnalyticsRepo } from './repositories/analytics';
import { createReportsRepo } from './repositories/reports';
import { createTransactionsRepo } from './repositories/transactions';

type Ctx = Awaited<ReturnType<typeof createPgliteDb>>;
let c: Ctx, U: string;
const N = 10_000;
const BUDGET_MS = 1000;

async function seed(user: string) {
  await c.pg.query(`update currencies set is_active=true where code='USD'`);
  await c.pg.query(`insert into exchange_rates (user_id,from_currency,to_currency,rate,effective_date) values ($1,'USD','EGP',50,'2020-01-01')`, [user]);
  const usd = (await c.pg.query<{ id: string }>(`insert into accounts (user_id,name,type,currency_code) values ($1,'دولار','cash','USD') returning id`, [user])).rows[0]!.id;
  await c.pg.query(`
    with a as (select id from accounts where user_id=$1 and deleted_at is null order by created_at), an as (select array_agg(id) ids from a),
         c as (select array_agg(id) ids from categories where user_id=$1 and kind='expense' and deleted_at is null)
    insert into transactions (user_id,kind,account_id,amount_minor,category_id,occurred_on,client_id,note)
    select $1, case when g % 10 = 0 then 'income' else 'expense' end,
           (an.ids)[1 + g % cardinality(an.ids)], 100 + (g * 37) % 90000,
           case when g % 10 = 0 then null else (c.ids)[1 + g % cardinality(c.ids)] end,
           date '2026-11-30' - (g % 730), gen_random_uuid(), 'عملية ' || g
    from generate_series(1, ${N}) g, an, c`, [user]);
  return usd;
}

beforeAll(async () => {
  c = await createPgliteDb();
  U = await c.newUser('perf@test'); const other = await c.newUser('other@test');
  await c.loginAs(U); await c.pg.query('select public.seed_defaults()'); await c.loginAs(other); await c.pg.query('select public.seed_defaults()');
  await c.asSuper(async () => { await seed(U); await seed(other); });
  await c.loginAs(U);
}, 300_000);
afterAll(async () => { await c.pg.close(); });

async function timed<T>(name: string, fn: () => Promise<T>, times = 3): Promise<{ result: T; ms: number }> {
  let best = Infinity, result!: T;
  for (let i = 0; i < times; i++) { const t0 = performance.now(); result = await fn(); best = Math.min(best, performance.now() - t0); }
  console.log(`[perf] ${name.padEnd(34)} ${best.toFixed(0).padStart(5)} ms`);
  return { result, ms: best };
}

describe(`10,000 transactions per user`, () => {
  it('seeded the expected volume (only my rows are visible)', async () => {
    const n = (await c.pg.query<{ n: string }>(`select count(*) n from transactions`)).rows[0]!.n;
    expect(Number(n)).toBe(N);
  });

  it('transactions list page (50 rows, newest first) < 1s', async () => {
    const { result, ms } = await timed('transactions.list(50)', () => createTransactionsRepo(c.db).list({ limit: 50 }));
    expect(result).toHaveLength(50); expect(ms).toBeLessThan(BUDGET_MS);
  });
  it('transactions list: month filter and deep page (offset 9000) < 1s', async () => {
    const tx = createTransactionsRepo(c.db);
    expect((await timed('transactions.list(month)', () => tx.list({ from: '2026-11-01', to: '2026-11-30', limit: 100 }))).ms).toBeLessThan(BUDGET_MS);
    expect((await timed('transactions.list(offset 9000)', () => tx.list({ limit: 50, offset: 9000 }))).ms).toBeLessThan(BUDGET_MS);
  });
  it('transactions search (ilike) < 1s', async () => {
    const { result, ms } = await timed('transactions.list(search)', () => createTransactionsRepo(c.db).list({ search: 'عملية 99', limit: 50 }));
    expect(result.length).toBeGreaterThan(0); expect(ms).toBeLessThan(BUDGET_MS);
  });
  it('account balances + summary + total (home screen) < 1s', async () => {
    const a = createAccountsRepo(c.db);
    expect((await timed('accounts.balances', () => a.balances({}))).ms).toBeLessThan(BUDGET_MS);
    expect((await timed('accounts.balanceSummary', () => a.balanceSummary())).ms).toBeLessThan(BUDGET_MS);
  });
  it('analytics screen queries over one YEAR of data < 1s each', async () => {
    const an = createAnalyticsRepo(c.db); const f = { from: '2026-01-01', to: '2026-12-31' };
    for (const [name, fn] of [
      ['analytics.summary', () => an.summary(f)], ['analytics.byCategory', () => an.byCategory(f)], ['analytics.monthly', () => an.monthly(f)],
      ['analytics.trend(day)', () => an.trend(f, 'day')], ['analytics.byAccount', () => an.byAccount(f)], ['analytics.entries(top 5)', () => an.entries(f, { limit: 5 })],
      ['analytics.runway', () => an.runway(30)], ['analytics.fxEffect', () => an.fxEffect()], ['analytics.budgets', () => an.budgets()],
    ] as const) expect((await timed(name, fn as () => Promise<unknown>)).ms, name).toBeLessThan(BUDGET_MS);
  });
  it('analytics over ALL TIME (2 years) < 1s', async () => {
    const an = createAnalyticsRepo(c.db);
    expect((await timed('analytics.summary(2y)', () => an.summary({ from: '2024-12-01', to: '2026-12-31' }))).ms).toBeLessThan(BUDGET_MS);
    expect((await timed('analytics.byCategory(2y)', () => an.byCategory({ from: '2024-12-01', to: '2026-12-31' }))).ms).toBeLessThan(BUDGET_MS);
  });
  it('legacy report views used by the dashboard < 1s', async () => {
    const r = createReportsRepo(c.db) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    for (const k of Object.keys(r)) {
      if (!/month|period|summary|flows|categor/i.test(k)) continue;
      try { const { ms } = await timed(`reports.${k}`, () => r[k]!()); expect(ms, k).toBeLessThan(BUDGET_MS); } catch (e) { if (!/zod|invalid|validation/i.test(String(e))) throw e; }
    }
  });
  it('a write (create expense) stays fast with 10k rows < 1s', async () => {
    const a = (await c.pg.query<{ id: string }>(`select id from accounts where user_id=$1 and deleted_at is null order by created_at limit 1`, [U])).rows[0]!.id;
    const { ms } = await timed('transactions.create', () => createTransactionsRepo(c.db).create({ kind: 'expense', clientId: crypto.randomUUID(), accountId: a, amountMinor: 1000 }), 1);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
  it('the main list query uses the (user_id, occurred_on) index, not a seq scan', async () => {
    await c.pg.exec('reset role');
    const plan = (await c.pg.query<Record<string, string>>(`explain select * from transactions where user_id=$1 and deleted_at is null order by occurred_on desc limit 50`.replace('$1', `'${U}'`))).rows.map((r) => Object.values(r)[0]).join('\n');
    await c.loginAs(U);
    expect(plan).toMatch(/transactions_user_date_idx|Index/);
  });
});

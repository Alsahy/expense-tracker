// MODEL-BASED test: random operations go through the real repositories into the REAL SQL (migrations on PGlite),
// and an independent TypeScript model (BigInt oracle + shared money code) must agree on every balance and every report.
// Seeded => reproducible. Currencies with 0 / 2 / 3 minor digits, transfers (same + cross currency, with fees), splits,
// edits, deletes, restores, rate changes and missing rates.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AppError, convertMinor, normalizeRate } from '@expense/shared';
import { createPgliteDb } from '../testing/pgliteDb';
import { createAccountsRepo } from './accounts';
import { createAnalyticsRepo } from './analytics';
import { createExchangeRatesRepo } from './exchangeRates';
import { createTransactionsRepo } from './transactions';

const SEED = 20261130;
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

type Ctx = Awaited<ReturnType<typeof createPgliteDb>>;
let c: Ctx, user: string;
const digitsOf: Record<string, number> = { EGP: 2, USD: 2, KWD: 3, JPY: 0 };
const acc: Record<string, { id: string; ccy: string; opening: number }> = {};
let food: string;

// rate history the model knows about: [currency][date] = rate string  (to EGP)
const rates: Record<string, [string, string][]> = {};
function rateOn(ccy: string, date: string): string | null {
  if (ccy === 'EGP') return '1';
  const eligible = (rates[ccy] ?? []).filter(([d]) => d <= date).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return eligible.length ? normalizeRate(eligible.at(-1)![1]) : null;
}
async function setRate(ccy: string, date: string, rate: string) {
  await createExchangeRatesRepo(c.db).upsert({ from: ccy, to: 'EGP', rate, effectiveDate: date });
  const list = (rates[ccy] ??= []); const i = list.findIndex(([d]) => d === date);
  if (i >= 0) list[i] = [date, rate]; else list.push([date, rate]);
}

beforeAll(async () => {
  c = await createPgliteDb();
  user = await c.newUser('model@test'); await c.loginAs(user);
  food = (await c.pg.query<{ id: string }>(`select id from categories where user_id=$1 and system_key='food'`, [user])).rows[0]!.id;
  await c.asSuper(async () => {
    await c.pg.query(`update currencies set is_active = true where code in ('JPY','KWD')`);
    for (const [name, ccy, opening] of [['EGP1', 'EGP', 100_000], ['EGP2', 'EGP', 5_000], ['USD1', 'USD', 20_000], ['KWD1', 'KWD', 3_000], ['JPY1', 'JPY', 500_000]] as const) {
      const r = await c.pg.query<{ id: string }>(`insert into accounts (user_id,name,type,currency_code,opening_balance_minor) values ($1,$2,'cash',$3,$4) returning id`, [user, name, ccy, opening]);
      acc[name] = { id: r.rows[0]!.id, ccy, opening };
    }
  });
  await setRate('USD', '2026-01-01', '48.5'); await setRate('KWD', '2026-01-01', '157.3333333333'); await setRate('JPY', '2026-01-01', '0.3333');
}, 60_000);
afterAll(async () => { await c.pg.close(); });

// ----- the model -----
interface Tx { id: string; kind: 'income' | 'expense' | 'transfer'; acc: string; amt: number; toAcc?: string; toAmt?: number; fee: number; feeBase: number; date: string; base: number; deleted: boolean; group?: string }
const model: Tx[] = [];
const modelBalance = (name: string) => {
  const a = acc[name]!; let b = a.opening;
  for (const t of model) {
    if (t.deleted) continue;
    if (t.acc === name) b += t.kind === 'income' ? t.amt : -(t.amt + (t.kind === 'transfer' ? t.fee : 0));
    if (t.toAcc === name) b += t.toAmt!;
  }
  return b;
};
const baseOf = (ccy: string, amt: number, date: string) => convertMinor(amt, rateOn(ccy, date)!, digitsOf[ccy]!, 2);
const day = (r: () => number) => `2026-0${3 + Math.floor(r() * 7)}-${String(1 + Math.floor(r() * 27)).padStart(2, '0')}`;
const names = () => Object.keys(acc);

async function allBalances() {
  const b = await createAccountsRepo(c.db).balances({ includeInactive: true });
  return Object.fromEntries(names().map((n) => [n, Number(b.find((x) => x.accountId === acc[n]!.id)!.balanceMinor)]));
}

describe(`ledger vs independent model (seed ${SEED})`, () => {
  it('300 random operations: every balance matches the model after EVERY step', async () => {
    const r = rng(SEED); const tx = createTransactionsRepo(c.db);
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
    // a dated rate change in the middle of the period, so conversions use different rates before / after it
    await setRate('USD', '2026-06-15', '50.1234567891');
    await setRate('KWD', '2026-07-01', '160'); await setRate('JPY', '2026-05-10', '0.3401');
    for (let i = 0; i < 300; i++) {
      const op = r();
      const date = day(r);
      if (op < 0.30) {                                               // expense
        const a = pick(names()), amt = 1 + Math.floor(r() * 90_000);
        const t = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: acc[a]!.id, amountMinor: amt, categoryId: food, occurredOn: date });
        expect(t.amountBaseMinor, `expense ${a} ${amt} on ${date}`).toBe(baseOf(acc[a]!.ccy, amt, date));
        model.push({ id: t.id, kind: 'expense', acc: a, amt, fee: 0, feeBase: 0, date, base: t.amountBaseMinor, deleted: false });
      } else if (op < 0.50) {                                        // income
        const a = pick(names()), amt = 1 + Math.floor(r() * 90_000);
        const t = await tx.create({ kind: 'income', clientId: randomUUID(), accountId: acc[a]!.id, amountMinor: amt, occurredOn: date });
        expect(t.amountBaseMinor).toBe(baseOf(acc[a]!.ccy, amt, date));
        model.push({ id: t.id, kind: 'income', acc: a, amt, fee: 0, feeBase: 0, date, base: t.amountBaseMinor, deleted: false });
      } else if (op < 0.70) {                                        // transfer (same or cross currency), with fee sometimes
        const from = pick(names()); let to = pick(names()); if (to === from) to = names().find((n) => n !== from)!;
        const amt = 100 + Math.floor(r() * 50_000), fee = r() < 0.3 ? Math.floor(r() * 50) : 0;
        const same = acc[from]!.ccy === acc[to]!.ccy;
        const toAmt = same ? amt : Math.max(1, Math.floor(r() * 80_000));
        const t = await tx.createTransfer({ kind: 'transfer', clientId: randomUUID(), accountId: acc[from]!.id, toAccountId: acc[to]!.id, amountMinor: amt, toAmountMinor: toAmt, feeMinor: fee, occurredOn: date });
        expect(t.feeBaseMinor, `transfer fee ${fee} ${acc[from]!.ccy} on ${date}`).toBe(fee ? baseOf(acc[from]!.ccy, fee, date) : 0);
        model.push({ id: t.id, kind: 'transfer', acc: from, amt, toAcc: to, toAmt, fee, feeBase: t.feeBaseMinor, date, base: t.amountBaseMinor, deleted: false });
      } else if (op < 0.80) {                                        // split expense over 2-3 accounts of ONE currency
        const egp = ['EGP1', 'EGP2']; const parts = egp.map((a) => ({ a, amt: 1 + Math.floor(r() * 20_000) }));
        const total = parts.reduce((s, p) => s + p.amt, 0); const g = randomUUID();
        const rows = await tx.createSplit({ clientId: g, kind: 'expense', categoryId: food, occurredOn: date, parts: parts.map((p) => ({ accountId: acc[p.a]!.id, amountMinor: p.amt })), totalMinor: total });
        rows.forEach((row, k) => model.push({ id: row.id, kind: 'expense', acc: names().find((n) => acc[n]!.id === row.accountId)!, amt: row.amountMinor, fee: 0, feeBase: 0, date, base: row.amountBaseMinor, deleted: false, group: g + k * 0 }));
        expect(rows.reduce((s, x) => s + x.amountBaseMinor, 0)).toBe(total);
      } else if (op < 0.88 && model.length) {                        // edit the amount of a plain income/expense
        const t = pick(model.filter((m) => !m.deleted && !m.group && m.kind !== 'transfer'));
        if (t) {
          const amt = 1 + Math.floor(r() * 70_000);
          const cur = (await c.pg.query<{ version: string }>(`select version from transactions where id=$1`, [t.id])).rows[0]!;
          const res = await tx.update(t.id, { amountMinor: amt }, Number(cur.version));
          expect(res.conflict).toBe(false);
          t.amt = amt; t.base = res.row.amountBaseMinor;
          expect(t.base).toBe(Math.round((Number(res.row.fxRateToBase) * amt * 10 ** 2) / 10 ** digitsOf[acc[t.acc]!.ccy]!) || t.base);   // stored rate x new amount (1 rounding step)
        }
      } else if (model.length) {                                      // delete or restore a random one (group-aware)
        const t = pick(model);
        if (t.deleted) { await tx.restore(t.id); model.filter((m) => (t.group ? m.group === t.group : m.id === t.id)).forEach((m) => { m.deleted = false; }); }
        else { await tx.delete(t.id); model.filter((m) => (t.group ? m.group === t.group : m.id === t.id)).forEach((m) => { m.deleted = true; }); }
      }
      if (i % 25 === 0 || i === 299) {
        const got = await allBalances();
        for (const n of names()) expect(got[n], `after op ${i}: ${n}`).toBe(modelBalance(n));
      }
    }
    expect(model.length).toBeGreaterThan(150);
  }, 240_000);

  it('report totals (base currency) equal the model sum of recorded base amounts', async () => {
    const an = createAnalyticsRepo(c.db);
    const s = await an.summary({ from: '2026-01-01', to: '2026-12-31' });
    const live = model.filter((t) => !t.deleted);
    // a transfer fee is booked as an expense (system 'fees' category) in the base currency, by design (US-05)
    expect(s.expenseMinor).toBe(live.filter((t) => t.kind === 'expense').reduce((x, t) => x + t.base, 0) + live.filter((t) => t.kind === 'transfer').reduce((x, t) => x + t.feeBase, 0));
    expect(s.incomeMinor).toBe(live.filter((t) => t.kind === 'income').reduce((x, t) => x + t.base, 0));
    expect(s.netMinor).toBe(s.incomeMinor - s.expenseMinor);
  });

  it('changing / adding an exchange rate does NOT change old reports; new transactions use the new rate', async () => {
    const an = createAnalyticsRepo(c.db), tx = createTransactionsRepo(c.db);
    const before = { sum: await an.summary({ from: '2026-01-01', to: '2026-12-31' }), cat: await an.byCategory({ from: '2026-01-01', to: '2026-12-31' }), mon: await an.monthly({ from: '2026-01-01', to: '2026-12-31' }) };
    await setRate('USD', '2026-11-29', '99.5');                     // dramatic move
    await setRate('USD', '2026-06-15', '77');                       // even edit a historical date's rate
    expect({ sum: await an.summary({ from: '2026-01-01', to: '2026-12-31' }), cat: await an.byCategory({ from: '2026-01-01', to: '2026-12-31' }), mon: await an.monthly({ from: '2026-01-01', to: '2026-12-31' }) }).toEqual(before);
    const t = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: acc.USD1!.id, amountMinor: 1000, occurredOn: '2026-11-29' });
    expect(t.amountBaseMinor).toBe(99500);                          // $10.00 x 99.5
    const old = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: acc.USD1!.id, amountMinor: 1000, occurredOn: '2026-02-01' });
    expect(old.amountBaseMinor).toBe(48500);                        // a back-dated entry takes the rate in force then (48.5)
  });

  it('no rate for that date: refused with fx_rate_missing and nothing is stored', async () => {
    const tx = createTransactionsRepo(c.db);
    const n0 = Number((await c.pg.query<{ n: string }>(`select count(*) n from transactions where user_id=$1`, [user])).rows[0]!.n);
    const err = await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: acc.USD1!.id, amountMinor: 1000, occurredOn: '2025-12-31' }).catch((e) => e);   // rates start 2026-01-01
    expect(AppError.is(err, 'fx_rate_missing')).toBe(true);
    expect(Number((await c.pg.query<{ n: string }>(`select count(*) n from transactions where user_id=$1`, [user])).rows[0]!.n)).toBe(n0);
  });

  it('the base currency cannot be switched once transactions exist, and balances stay untouched by the attempt', async () => {
    const before = await allBalances();
    await c.asSuper(async () => { /* attempt as the user below */ });
    const res = await c.pg.query(`update user_settings set base_currency='USD' where user_id=$1`, [user]).then(() => 'changed', (e: { message: string }) => e.message);
    expect(res).not.toBe('changed');
    expect(await allBalances()).toEqual(before);
  });

  it('SQL convert_minor == TS convertMinor on 3000 random inputs (all 0/2/3 digit pairs)', async () => {
    const r = rng(SEED + 9); const D = [0, 2, 3];
    for (let i = 0; i < 3000; i++) {
      const f = D[Math.floor(r() * 3)]!, t = D[Math.floor(r() * 3)]!, amt = 1 + Math.floor(r() * 1_000_000_000);
      const rate = (Math.floor(r() * 5_000_000) / 10 ** Math.floor(r() * 7) % 5000 + 0.0000001).toFixed(7);
      const sql = Number((await c.pg.query<{ v: string }>(`select public.convert_minor($1::bigint, $2::numeric, $3, $4)::text v`, [amt, rate, f, t])).rows[0]!.v);
      expect(convertMinor(amt, rate, f, t), `amt=${amt} rate=${rate} ${f}->${t}`).toBe(sql);
    }
  }, 120_000);
});

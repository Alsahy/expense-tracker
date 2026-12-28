// LIVE integration: the real repositories against a REAL local Supabase (GoTrue + PostgREST + Postgres with the migrations).
// Skipped unless SUPABASE_LOCAL_URL / SUPABASE_LOCAL_ANON_KEY are set. CI does:  supabase start  ->  export those from `supabase status -o env`.
//   SUPABASE_LOCAL_URL=http://127.0.0.1:54321 SUPABASE_LOCAL_ANON_KEY=... npx vitest run apps/web/src/api/live.integration.test.ts
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createRepositories } from './repositories';
import type { Db } from './repositories/base';

const URL_ = process.env.SUPABASE_LOCAL_URL, KEY = process.env.SUPABASE_LOCAL_ANON_KEY;

async function user(label: string) {
  const db = createClient(URL_!, KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const email = `${label}-${randomUUID().slice(0, 8)}@live.test`;
  const { data, error } = await db.auth.signUp({ email, password: 'Passw0rd!live' });
  if (error || !data.session) throw new Error(`signUp failed (is "enable_confirmations" off in supabase/config.toml?): ${error?.message}`);
  await db.rpc('seed_defaults');
  return { db: db as unknown as Db, raw: db, id: data.user!.id, repos: createRepositories(db as unknown as Db) };
}

describe.skipIf(!URL_ || !KEY)('repositories against a real local Supabase', () => {
  it('seeds defaults once; create / transfer / edit / delete keep balances exact', async () => {
    const a = await user('a');
    const accounts = await a.repos.accounts.balances({ includeInactive: true });
    expect(accounts.length).toBeGreaterThanOrEqual(3);
    const [cash, wallet] = accounts;
    const cat = (await a.repos.categories.list()).find((c) => c.kind === 'expense')!;
    const income = await a.repos.transactions.create({ kind: 'income', clientId: randomUUID(), accountId: cash!.accountId, amountMinor: 100_000 } as never);
    const exp = await a.repos.transactions.create({ kind: 'expense', clientId: randomUUID(), accountId: cash!.accountId, amountMinor: 12_550, categoryId: cat.id } as never);
    await a.repos.transactions.createTransfer({ kind: 'transfer', clientId: randomUUID(), accountId: cash!.accountId, toAccountId: wallet!.accountId, amountMinor: 40_000, toAmountMinor: 40_000, feeMinor: 500 } as never);
    let bal = Object.fromEntries((await a.repos.accounts.balances({})).map((b) => [b.accountId, Number(b.balanceMinor)]));
    expect(bal[cash!.accountId]).toBe(100_000 - 12_550 - 40_000 - 500);
    expect(bal[wallet!.accountId]).toBe(40_000);
    const up = await a.repos.transactions.update(exp.id, { amountMinor: 20_000 }, exp.version);
    expect(up.conflict).toBe(false);
    await a.repos.transactions.delete(income.id);
    bal = Object.fromEntries((await a.repos.accounts.balances({})).map((b) => [b.accountId, Number(b.balanceMinor)]));
    expect(bal[cash!.accountId]).toBe(-20_000 - 40_000 - 500);
    await a.repos.transactions.restore(income.id);
    expect(Number((await a.repos.accounts.balances({})).find((b) => b.accountId === cash!.accountId)!.balanceMinor)).toBe(100_000 - 20_000 - 40_000 - 500);
  }, 60_000);

  it('RLS on the real stack: B sees nothing of A, cannot edit/delete A\'s rows; anon is refused', async () => {
    const a = await user('a'), b = await user('b');
    const acct = (await a.repos.accounts.balances({}))[0]!;
    const tx = await a.repos.transactions.create({ kind: 'expense', clientId: randomUUID(), accountId: acct.accountId, amountMinor: 777, note: 'سر-A' } as never);
    expect((await b.raw.from('transactions').select('*').eq('id', tx.id)).data).toEqual([]);
    expect((await b.raw.from('accounts').select('*').eq('id', acct.accountId)).data).toEqual([]);
    const upd = await b.raw.from('transactions').update({ amount_minor: 1 }).eq('id', tx.id).select();
    expect(upd.data ?? []).toEqual([]);
    await b.repos.transactions.delete(tx.id).catch(() => undefined);              // refused or a no-op: either way A's row must survive
    expect(Number((await a.repos.transactions.list({ limit: 10 })).find((t) => t.id === tx.id)!.amountMinor)).toBe(777);
    const anon = createClient(URL_!, KEY!, { auth: { persistSession: false } });
    const r = await anon.from('transactions').select('*');
    expect(r.error ?? r.data?.length === 0).toBeTruthy();
  }, 60_000);
});

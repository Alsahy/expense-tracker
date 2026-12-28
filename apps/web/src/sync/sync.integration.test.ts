// The offline queue + conflict rules against the REAL SQL (migrations on PGlite).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createPgliteDb } from '../api/testing/pgliteDb';
import { createAccountsRepo } from '../api/repositories/accounts';
import { createTransactionsRepo } from '../api/repositories/transactions';
import { createSyncEngine } from './engine';
import { MemoryQueueStore } from './queueStore';

type Ctx = Awaited<ReturnType<typeof createPgliteDb>>;
let c: Ctx, user: string, cash: string, wallet: string;
let tx: ReturnType<typeof createTransactionsRepo>, accounts: ReturnType<typeof createAccountsRepo>;
const bal = async (id: string) => Number((await accounts.balances({ includeInactive: true })).find((b) => b.accountId === id)!.balanceMinor);
const countRows = async () => Number((await c.pg.query<{ n: string }>(`select count(*) n from transactions where user_id=$1`, [user])).rows[0]!.n);

beforeAll(async () => {
  c = await createPgliteDb();
  user = await c.newUser('sync@test'); await c.loginAs(user);
  const idOf = async (n: string) => (await c.pg.query<{ id: string }>(`select id from accounts where user_id=$1 and name=$2`, [user, n])).rows[0]!.id;
  cash = await idOf('كاش'); wallet = await idOf('محفظة موبايل');
  tx = createTransactionsRepo(c.db); accounts = createAccountsRepo(c.db);
}, 60_000);
afterAll(async () => { await c.pg.close(); });

const engineOver = (store: MemoryQueueStore, online: () => boolean) => createSyncEngine({
  userId: 'u', store, isOnline: online,
  send: async (op) => { if (op.mode === 'split') await tx.createSplit(op.input as never); else await tx.create(op.input as never); },
});
const expense = (amountMinor: number, accountId = cash) => { const id = randomUUID(); return { id, input: { kind: 'expense' as const, clientId: id, accountId, amountMinor, note: `n${amountMinor}` } }; };

describe('offline queue -> real database', () => {
  it('5 queued while offline are applied exactly once each when the connection returns (even if flush is triggered repeatedly)', async () => {
    const store = new MemoryQueueStore(); let online = false; const e = engineOver(store, () => online);
    const before = await bal(cash), rows0 = await countRows();
    for (const a of [1000, 2000, 3000, 4000, 5000]) { const x = expense(a); await e.submit({ id: x.id, mode: 'single', input: x.input as never, rows: [], today: '2026-11-29', createdAt: new Date().toISOString() }); }
    expect(e.getStatus().pending).toBe(5); expect(await countRows()).toBe(rows0);
    online = true; e.connectivityChanged(); await Promise.all([e.flush(), e.flush()]); e.connectivityChanged();
    await e.flush();
    expect(e.getStatus()).toMatchObject({ pending: 0, failed: 0 });
    expect(await countRows()).toBe(rows0 + 5);
    expect(await bal(cash)).toBe(before - 15000);
  });

  it('crash after the server accepted (op still in the local queue): the replay changes NOTHING', async () => {
    const store = new MemoryQueueStore(); let online = false; const e = engineOver(store, () => online);
    const x = expense(7777); const rows0 = await countRows(), before = await bal(cash);
    await e.submit({ id: x.id, mode: 'single', input: x.input as never, rows: [], today: '2026-11-29', createdAt: new Date().toISOString() });
    store.failRemove = 1; online = true; await e.flush();                    // accepted by the DB, but the local delete "crashed"
    expect(await countRows()).toBe(rows0 + 1);
    const reopened = engineOver(store, () => true); await reopened.ready;
    expect(reopened.getStatus().pending).toBe(1);
    await reopened.flush();                                                  // replay
    expect(await countRows()).toBe(rows0 + 1); expect(await bal(cash)).toBe(before - 7777);
    expect(reopened.getStatus().pending).toBe(0);
  });

  it('a split replayed: still exactly its parts, balances move once', async () => {
    const gid = randomUUID(); const input = { clientId: gid, kind: 'expense' as const, totalMinor: 5000, parts: [{ accountId: cash, amountMinor: 3000 }, { accountId: wallet, amountMinor: 2000 }] };
    const rows0 = await countRows(), cb = await bal(cash), wb = await bal(wallet);
    await tx.createSplit(input as never); await tx.createSplit(input as never);
    expect(await countRows()).toBe(rows0 + 2); expect(await bal(cash)).toBe(cb - 3000); expect(await bal(wallet)).toBe(wb - 2000);
  });
});

describe('two devices edit the same transaction (last write wins + warning)', () => {
  it('B saves first, A (older copy) saves second: A\'s values win, A is told about the conflict, version/updated_at move forward', async () => {
    const x = expense(1200); const created = await tx.create(x.input as never);
    const base = created.version;                                            // both devices loaded this version
    const b = await tx.update(created.id, { note: 'من اللاب' } as never, base);
    expect(b.conflict).toBe(false); expect(b.row.version).toBe(base + 1);
    const stamp = async () => new Date((await c.pg.query<{ u: string }>(`select updated_at u from transactions where id=$1`, [created.id])).rows[0]!.u).getTime();
    const tB = await stamp();
    const a = await tx.update(created.id, { note: 'من الفون', amountMinor: 1500 } as never, base);     // stale base
    expect(a.conflict).toBe(true);
    expect(a.row).toMatchObject({ note: 'من الفون', amountMinor: 1500, version: base + 2 });       // last write wins, nothing is lost silently
    const { rows } = await c.pg.query<{ note: string; updated_at: string; v: number }>(`select note, updated_at, version v from transactions where id=$1`, [created.id]);
    expect(rows[0]!.note).toBe('من الفون');
    expect(await stamp()).toBeGreaterThanOrEqual(tB);                       // updated_at (server clock) orders the writes
  });

  it('sequential edits (each based on the latest version) never raise a conflict', async () => {
    const created = await tx.create(expense(900).input as never);
    const r1 = await tx.update(created.id, { note: 'a' } as never, created.version);
    const r2 = await tx.update(created.id, { note: 'b' } as never, r1.row.version);
    expect([r1.conflict, r2.conflict]).toEqual([false, false]);
  });

  it('editing something the other device already deleted is refused clearly (not silently recreated)', async () => {
    const created = await tx.create(expense(800).input as never);
    await tx.delete(created.id);
    const e = await tx.update(created.id, { note: 'x' } as never, created.version).then(() => null, (x) => x);
    expect(e).toMatchObject({ code: expect.stringMatching(/not_found|transaction_not_found/) });
  });
});

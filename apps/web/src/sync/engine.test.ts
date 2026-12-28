import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@expense/shared';
import { createSyncEngine, type NewOp } from './engine';
import { IdbQueueStore, MemoryQueueStore, type QueuedOp } from './queueStore';

const mk = (i: number): NewOp => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, mode: 'single', rows: [], today: '2026-11-29', createdAt: new Date(i).toISOString(),
  input: { kind: 'expense', clientId: `c${i}`, accountId: 'a', amountMinor: i * 100 } as never });

/** a "server" that is idempotent on op.id, like the real unique (user_id, client_id) */
function server() {
  const rows = new Map<string, QueuedOp>(); const sentLog: string[] = []; let down = false; let failOn: ((op: QueuedOp) => AppError | null) | null = null; let dropAfter = Infinity;
  return {
    rows, sentLog,
    setDown: (v: boolean) => { down = v; }, failOn: (f: typeof failOn) => { failOn = f; }, dropAfter: (n: number) => { dropAfter = n; },
    send: async (op: QueuedOp) => {
      if (down || sentLog.length >= dropAfter) throw new AppError('network');
      const bad = failOn?.(op); if (bad) throw bad;
      sentLog.push(op.id); if (!rows.has(op.id)) rows.set(op.id, op);
    },
  };
}
function setup(o: { online?: boolean; store?: MemoryQueueStore; userId?: string } = {}) {
  const store = o.store ?? new MemoryQueueStore(); const srv = server(); let online = o.online ?? true;
  const timers: { fn: () => void; ms: number }[] = [];
  const onSynced = vi.fn(), onFailed = vi.fn();
  const engine = createSyncEngine({ userId: o.userId ?? 'u1', store, send: srv.send, isOnline: () => online, onSynced, onFailed,
    schedule: (fn, ms) => { const t = { fn, ms }; timers.push(t); return () => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }; } });
  return { store, srv, engine, timers, onSynced, onFailed, setOnline: (v: boolean) => { online = v; engine.connectivityChanged(); } };
}

describe('offline queue: 5 transactions with no internet, then it comes back', () => {
  it('saves all 5 on the device (nothing sent), then sends them once each, in order, automatically', async () => {
    const t = setup({ online: false });
    const results = [];
    for (let i = 1; i <= 5; i++) results.push(await t.engine.submit(mk(i)));
    expect(results).toEqual(Array(5).fill('queued'));
    expect(t.srv.sentLog).toHaveLength(0);
    expect(t.engine.getStatus()).toMatchObject({ online: false, pending: 5, failed: 0, syncing: false });
    expect(await t.store.all('u1')).toHaveLength(5);                                   // durable

    t.setOnline(true);                                                                // 'online' event
    await vi.waitFor(() => expect(t.engine.getStatus().pending).toBe(0));
    expect(t.srv.sentLog).toEqual([1, 2, 3, 4, 5].map((i) => mk(i).id));               // FIFO, each once
    expect(t.srv.rows.size).toBe(5);
    expect(t.engine.getStatus()).toMatchObject({ online: true, pending: 0, syncing: false });
    expect(t.engine.getStatus().lastSyncAt).not.toBeNull();
    expect(await t.store.all('u1')).toHaveLength(0);
    expect(t.onSynced).toHaveBeenCalledWith(5);
  });

  it('survives a reload: a NEW engine on the same store still holds the 5 and sends them', async () => {
    const t = setup({ online: false });
    for (let i = 1; i <= 5; i++) await t.engine.submit(mk(i));
    const again = createSyncEngine({ userId: 'u1', store: t.store, send: t.srv.send, isOnline: () => true });
    await again.ready;
    expect(again.getStatus().pending).toBe(5);
    expect(await again.flush()).toBe(5);
    expect(t.srv.rows.size).toBe(5);
  });

  it('connection drops in the middle: 2 went, 3 wait, then ALL 5 exist exactly once', async () => {
    const t = setup({ online: false });
    for (let i = 1; i <= 5; i++) await t.engine.submit(mk(i));
    t.srv.dropAfter(2); t.setOnline(true);
    await vi.waitFor(() => expect(t.engine.getStatus().pending).toBe(3));
    expect(t.engine.getStatus().online).toBe(false);                                   // we know the server is unreachable
    expect(t.timers).toHaveLength(1);                                                 // a retry is scheduled (backoff)
    t.srv.dropAfter(Infinity); t.timers[0]!.fn();
    await vi.waitFor(() => expect(t.engine.getStatus().pending).toBe(0));
    expect(t.srv.rows.size).toBe(5); expect(new Set(t.srv.sentLog).size).toBe(5);
    expect(t.engine.getStatus().online).toBe(true);
  });

  it('backoff grows 2s, 5s, 15s... and a manual retry resets it', async () => {
    const t = setup(); t.srv.setDown(true);
    expect(await t.engine.submit(mk(1))).toBe('queued');
    expect(t.timers.map((x) => x.ms)).toEqual([2000]);
    t.timers.pop()!.fn(); await vi.waitFor(() => expect(t.timers.map((x) => x.ms)).toEqual([5000]));
    t.timers.pop()!.fn(); await vi.waitFor(() => expect(t.timers.map((x) => x.ms)).toEqual([15000]));
    t.srv.setDown(false); expect(await t.engine.retryNow()).toBe(1);
    expect(t.engine.getStatus()).toMatchObject({ pending: 0, online: true });
  });
});

describe('idempotency (no duplicates)', () => {
  it('server accepted but the app died before removing it locally: the replay creates NO second row', async () => {
    const t = setup({ online: false });
    await t.engine.submit(mk(1));
    t.store.failRemove = 1;                                                          // crash after "OK"
    t.setOnline(true); await vi.waitFor(() => expect(t.srv.sentLog).toHaveLength(1));
    const reloaded = createSyncEngine({ userId: 'u1', store: t.store, send: t.srv.send, isOnline: () => true });
    await reloaded.ready;
    expect(reloaded.getStatus().pending).toBe(1);                                    // still queued locally
    await reloaded.flush();
    expect(t.srv.sentLog).toHaveLength(2);                                           // sent twice...
    expect(t.srv.rows.size).toBe(1);                                                 // ...stored once
    expect(await t.store.all('u1')).toHaveLength(0);
  });

  it('submitting the same id twice (double tap) queues it once', async () => {
    const t = setup({ online: false });
    await t.engine.submit(mk(1)); await t.engine.submit(mk(1));
    expect(t.engine.getStatus().pending).toBe(1); expect(await t.store.all('u1')).toHaveLength(1);
  });

  it('concurrent flushes never send the same op in parallel', async () => {
    const t = setup({ online: false });
    for (let i = 1; i <= 3; i++) await t.engine.submit(mk(i));
    t.setOnline(true);
    await Promise.all([t.engine.flush(), t.engine.flush(), t.engine.flush()]);
    expect(t.srv.sentLog).toHaveLength(3);
  });
});

describe('refusals', () => {
  it('online: a refused save rejects (the form rolls back) and is NOT left in the queue', async () => {
    const t = setup(); t.srv.failOn(() => new AppError('validation', { messageAr: 'المبلغ غلط' }));
    await expect(t.engine.submit(mk(1))).rejects.toMatchObject({ code: 'validation' });
    expect(t.engine.getStatus()).toMatchObject({ pending: 0, failed: 0 }); expect(await t.store.all('u1')).toHaveLength(0);
  });

  it('a queued op refused later is marked failed with the Arabic reason, the others still go, and it can be retried', async () => {
    const t = setup({ online: false });
    for (let i = 1; i <= 3; i++) await t.engine.submit(mk(i));
    let bad = true; t.srv.failOn((op) => (bad && op.id === mk(2).id ? new AppError('validation', { messageAr: 'المصدر اتأرشف' }) : null));
    t.setOnline(true); await vi.waitFor(() => expect(t.engine.getStatus()).toMatchObject({ pending: 0, failed: 1 }));
    expect(t.srv.rows.size).toBe(2);
    expect(t.engine.ops()[0]).toMatchObject({ id: mk(2).id, status: 'failed', error: { messageAr: 'المصدر اتأرشف' } });
    expect(t.onFailed).toHaveBeenCalledTimes(1);
    bad = false; expect(await t.engine.retryNow(true)).toBe(1);
    expect(t.srv.rows.size).toBe(3); expect(t.engine.getStatus().failed).toBe(0);
  });

  it('an expired login is NOT a refusal: the op waits (and is sent once the session is refreshed)', async () => {
    const t = setup(); let expired = true; t.srv.failOn(() => (expired ? new AppError('unauthorized') : null));
    expect(await t.engine.submit(mk(1))).toBe('queued');
    expect(t.engine.getStatus()).toMatchObject({ pending: 1, failed: 0 });
    expired = false; expect(await t.engine.retryNow()).toBe(1);
  });

  it('discarding a failed op removes it for good', async () => {
    const t = setup({ online: false }); await t.engine.submit(mk(1));
    t.srv.failOn(() => new AppError('forbidden')); t.setOnline(true);
    await vi.waitFor(() => expect(t.engine.getStatus().failed).toBe(1));
    await t.engine.discard(mk(1).id);
    expect(t.engine.getStatus()).toMatchObject({ pending: 0, failed: 0 }); expect(await t.store.all('u1')).toHaveLength(0);
  });

  it('a user never sees (or sends) another user\'s queued ops', async () => {
    const store = new MemoryQueueStore(); const a = setup({ store, userId: 'A', online: false }); await a.engine.submit(mk(1));
    const b = setup({ store, userId: 'B' }); await b.engine.ready;
    expect(b.engine.getStatus().pending).toBe(0); await b.engine.flush(); expect(b.srv.sentLog).toHaveLength(0);
  });
});

describe('IndexedDB store (fake-indexeddb)', () => {
  it('keeps FIFO order, survives a "restart" (new store object, same DB), isolates users, removes', async () => {
    const f = new IDBFactory(); const s1 = new IdbQueueStore(f);
    const base = (i: number, userId = 'u1'): QueuedOp => ({ ...mk(i), userId, attempts: 0, status: 'pending' });
    await s1.put(base(3)); await new Promise((r) => setTimeout(r, 2)); await s1.put(base(1)); await new Promise((r) => setTimeout(r, 2)); await s1.put(base(2)); await s1.put(base(7, 'other'));
    const s2 = new IdbQueueStore(f);
    expect((await s2.all('u1')).map((o) => o.id)).toEqual([mk(3).id, mk(1).id, mk(2).id]);     // insertion order, not id order
    await s2.put({ ...base(3), attempts: 4, status: 'failed' });                                  // update keeps its place
    const again = await s2.all('u1'); expect(again[0]).toMatchObject({ id: mk(3).id, attempts: 4, status: 'failed' });
    expect(again[0]).not.toHaveProperty('seq');
    await s2.remove(mk(1).id); expect((await s2.all('u1')).map((o) => o.id)).toEqual([mk(3).id, mk(2).id]);
    expect(await s2.all('other')).toHaveLength(1);
  });

  it('the whole offline flow works on the real IDB store', async () => {
    const f = new IDBFactory(); const srv = server();
    const e1 = createSyncEngine({ userId: 'u', store: new IdbQueueStore(f), send: srv.send, isOnline: () => false });
    for (let i = 1; i <= 5; i++) await e1.submit(mk(i));
    const e2 = createSyncEngine({ userId: 'u', store: new IdbQueueStore(f), send: srv.send, isOnline: () => true });   // app reopened
    await e2.ready; expect(e2.getStatus().pending).toBe(5);
    await e2.flush(); expect(srv.rows.size).toBe(5); expect(await new IdbQueueStore(f).all('u')).toHaveLength(0);
  });
});

import { toAppError, type AppError } from '@expense/shared';
import type { QueueStore, QueuedOp } from './queueStore';

export interface SyncStatus {
  /** browser says online AND the last attempt to reach the server did not fail */
  online: boolean;
  syncing: boolean;
  pending: number;
  failed: number;
  lastSyncAt: number | null;
  /** bumps whenever the overlay content changes */
  rev: number;
}
export type NewOp = Omit<QueuedOp, 'attempts' | 'status' | 'error' | 'userId'>;

export interface EngineDeps {
  userId: string;
  store: QueueStore;
  /** performs ONE write; must be idempotent on op.id (the server is: unique (user_id, client_id)) */
  send: (op: QueuedOp) => Promise<unknown>;
  isOnline: () => boolean;
  /** injectable for tests */
  schedule?: (fn: () => void, ms: number) => () => void;
  now?: () => number;
  /** called after a flush in which something reached the server (refresh lists, balances, reports) */
  onSynced?: (sent: number) => void;
  /** a queued write was refused for good (validation, permission...): it stays in the queue as 'failed' */
  onFailed?: (op: QueuedOp, e: AppError) => void;
}

const BACKOFF = [2_000, 5_000, 15_000, 30_000, 60_000];

/**
 * Offline-first write queue.
 *  - write-ahead: an op is stored BEFORE any network call, so closing the tab mid-request loses nothing;
 *  - FIFO, one at a time; a network-type error stops the run and retries later (backoff, 'online' event, manual);
 *  - a permanent error (validation / forbidden...) marks only that op 'failed' and the run continues;
 *  - no duplicates: the same client_id is replayed safely (server unique key), so "sent but not yet removed locally" is harmless.
 */
export function createSyncEngine(d: EngineDeps) {
  const schedule = d.schedule ?? ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
  const now = d.now ?? Date.now;
  let ops: QueuedOp[] = [];
  /** sent but the lists have not been re-fetched yet: still shown (deduped by id) so a row never blinks out */
  let sentUnacked: QueuedOp[] = [];
  let rev = 0;                      // bumped on every change of what is overlaid
  let reachable = true, syncing = false, lastSyncAt: number | null = null, attempt = 0;
  let cancelTimer: (() => void) | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const subs = new Set<() => void>();
  const syncedSubs = new Set<(sent: number, background: boolean) => void>();
  let snapshot: SyncStatus = compute();

  function compute(): SyncStatus {
    return { online: d.isOnline() && reachable, syncing, pending: ops.filter((o) => o.status === 'pending').length, failed: ops.filter((o) => o.status === 'failed').length, lastSyncAt, rev };
  }
  const emit = () => { const n = compute(); if (JSON.stringify(n) !== JSON.stringify(snapshot)) { snapshot = n; subs.forEach((f) => f()); } };

  const ready = d.store.all(d.userId).then((l) => { ops = l; rev++; emit(); });

  async function runFlush(ownerId?: string): Promise<{ sent: number; ownerError: AppError | null; ownerSent: boolean }> {
    await ready;
    let sent = 0, ownerError: AppError | null = null, ownerSent = false;
    if (!d.isOnline()) { reachable = true; emit(); return { sent, ownerError, ownerSent }; }
    syncing = ops.some((o) => o.status === 'pending'); emit();
    for (const op of [...ops]) {
      if (op.status !== 'pending') continue;
      try {
        await d.send(op);
      } catch (e) {
        const err = toAppError(e);
        // network / timeout / rate limit, or an expired login (the token is refreshed on reconnect): stop, keep everything, try again later
        if (err.retryable || err.code === 'unauthorized') {
          reachable = false; op.attempts++; await d.store.put(op).catch(() => undefined);
          syncing = false; emit(); plan();
          return { sent, ownerError, ownerSent };
        }
        if (op.id === ownerId) { ownerError = err; ops = ops.filter((o) => o.id !== op.id); rev++; await d.store.remove(op.id).catch(() => undefined); continue; }
        rev++; op.status = 'failed'; op.error = { code: err.code, messageAr: err.messageAr }; op.attempts++;
        await d.store.put(op).catch(() => undefined); d.onFailed?.(op, err); emit();
        continue;
      }
      reachable = true; attempt = 0; sent++; if (op.id === ownerId) ownerSent = true;
      ops = ops.filter((o) => o.id !== op.id); sentUnacked = [...sentUnacked, op]; rev++;
      try { await d.store.remove(op.id); } catch { /* replayed next time: harmless (idempotent) */ }
      lastSyncAt = now(); emit();
    }
    syncing = false; emit();
    if (sent > 0) { d.onSynced?.(sent); syncedSubs.forEach((f) => f(sent, ownerId === undefined)); }
    return { sent, ownerError, ownerSent };
  }

  function plan() {
    cancelTimer?.(); cancelTimer = null;
    if (!ops.some((o) => o.status === 'pending')) return;
    const ms = BACKOFF[Math.min(attempt++, BACKOFF.length - 1)]!;
    cancelTimer = schedule(() => { cancelTimer = null; void flush(); }, ms);
  }

  /** serialised: two flushes never run at once */
  const serial = <T,>(f: () => Promise<T>): Promise<T> => { const p = chain.then(f, f); chain = p.catch(() => undefined); return p; };
  const flush = (): Promise<number> => serial(() => runFlush()).then((r) => r.sent);

  return {
    ready,
    getStatus: (): SyncStatus => snapshot,
    /** `background` = the ops went out without the user pressing save (reconnect / retry), worth telling them */
    onSynced: (f: (sent: number, background: boolean) => void) => { syncedSubs.add(f); return () => { syncedSubs.delete(f); }; },
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    ops: (): readonly QueuedOp[] => ops,
    pendingOps: (): readonly QueuedOp[] => ops.filter((o) => o.status === 'pending'),
    /** what the screens overlay on top of server data: waiting + just-sent-not-yet-refetched */
    overlayOps: (): readonly QueuedOp[] => [...sentUnacked, ...ops.filter((o) => o.status === 'pending')],
    /** the lists were re-fetched: the just-sent ops are now real server rows */
    ack: (): void => { if (sentUnacked.length) { sentUnacked = []; rev++; emit(); } },

    /**
     * Save then try now. Resolves 'sent' (reached the server) or 'queued' (kept on the device, will sync);
     * REJECTS with the AppError when the server refuses THIS op for good (so the form can roll back and explain).
     */
    async submit(n: NewOp): Promise<'sent' | 'queued'> {
      await ready;
      const op: QueuedOp = { ...n, userId: d.userId, attempts: 0, status: 'pending' };
      if (!ops.some((o) => o.id === op.id)) { ops = [...ops, op]; rev++; emit(); await d.store.put(op); }   // visible at once; durable a few ms later, before any network call
      const r = await serial(() => runFlush(op.id));
      if (r.ownerError) { emit(); throw r.ownerError; }
      if (r.sent > 0 && !r.ownerSent) { /* others went out ahead of it */ }
      return r.ownerSent ? 'sent' : 'queued';
    },

    flush,
    /** manual "try again" (also re-arms failed ops when `includeFailed`) */
    async retryNow(includeFailed = false): Promise<number> {
      await ready;
      if (includeFailed) { for (const o of ops) if (o.status === 'failed') { rev++; o.status = 'pending'; delete o.error; await d.store.put(o).catch(() => undefined); } emit(); }
      attempt = 0; cancelTimer?.(); cancelTimer = null;
      return flush();
    },
    async discard(id: string): Promise<void> { ops = ops.filter((o) => o.id !== id); rev++; await d.store.remove(id).catch(() => undefined); emit(); },
    /** the browser came (back) online / went offline */
    connectivityChanged(): void { reachable = true; attempt = 0; emit(); if (d.isOnline()) void flush(); },
    dispose(): void { cancelTimer?.(); subs.clear(); syncedSubs.clear(); },
  };
}
export type SyncEngine = ReturnType<typeof createSyncEngine>;

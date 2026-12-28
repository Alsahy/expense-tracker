import type { CreateSplitInput, CreateTransactionInput } from '@expense/shared';
import type { TxRow } from '@/data/summary';

/** One write waiting to reach the server. `id` is the client_id (the split's group id): the server is idempotent on it. */
export interface QueuedOp {
  id: string;
  userId: string;
  mode: 'single' | 'split';
  input: CreateTransactionInput | CreateSplitInput;
  /** what the UI shows meanwhile (already formatted, so the list/balances survive a reload without the form context) */
  rows: TxRow[];
  today: string;
  createdAt: string;
  attempts: number;
  status: 'pending' | 'failed';
  error?: { code: string; messageAr: string };
}

export interface QueueStore {
  /** oldest first */
  all(userId: string): Promise<QueuedOp[]>;
  put(op: QueuedOp): Promise<void>;
  remove(id: string): Promise<void>;
}

export class MemoryQueueStore implements QueueStore {
  private m = new Map<string, QueuedOp>();
  private n = 0; private order = new Map<string, number>();
  failRemove = 0;                        // test hook: simulate a crash between "server said OK" and "removed locally"
  async all(userId: string) { return [...this.m.values()].filter((o) => o.userId === userId).sort((a, b) => this.order.get(a.id)! - this.order.get(b.id)!).map((o) => structuredClone(o)); }
  async put(op: QueuedOp) { if (!this.order.has(op.id)) this.order.set(op.id, this.n++); this.m.set(op.id, structuredClone(op)); }
  async remove(id: string) { if (this.failRemove > 0) { this.failRemove--; throw new Error('simulated crash'); } this.m.delete(id); this.order.delete(id); }
}

const DB = 'expense-offline', STORE = 'queue', VERSION = 1;

/** IndexedDB-backed queue (survives reloads / closing the app). Auto-increment key keeps FIFO order. */
export class IdbQueueStore implements QueueStore {
  private dbp: Promise<IDBDatabase> | null = null;
  constructor(private factory: IDBFactory = indexedDB) {}
  private db(): Promise<IDBDatabase> {
    this.dbp ??= new Promise((res, rej) => {
      const r = this.factory.open(DB, VERSION);
      r.onupgradeneeded = () => { const s = r.result.createObjectStore(STORE, { keyPath: 'id' }); s.createIndex('seq', 'seq'); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    return this.dbp;
  }
  private async run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.db();
    return new Promise<T>((res, rej) => {
      const t = db.transaction(STORE, mode); const rq = f(t.objectStore(STORE));
      t.oncomplete = () => res(rq.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  }
  async all(userId: string): Promise<QueuedOp[]> {
    const rows = await this.run('readonly', (s) => s.getAll() as IDBRequest<(QueuedOp & { seq: number })[]>);
    return rows.filter((o) => o.userId === userId).sort((a, b) => a.seq - b.seq).map(({ seq: _s, ...o }) => o as QueuedOp);
  }
  async put(op: QueuedOp): Promise<void> {
    const existing = await this.run('readonly', (s) => s.get(op.id) as IDBRequest<{ seq: number } | undefined>);
    const seq = existing?.seq ?? Date.now() * 1000 + Math.floor(Math.random() * 1000);   // monotonic enough for FIFO; kept on update
    await this.run('readwrite', (s) => s.put({ ...op, seq }));
  }
  async remove(id: string): Promise<void> { await this.run('readwrite', (s) => s.delete(id)); }
}

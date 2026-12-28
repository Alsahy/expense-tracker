import type { PersistedClient, Persister } from '@tanstack/react-query-persist-client';
import { persistQueryClientRestore, persistQueryClientSubscribe } from '@tanstack/react-query-persist-client';
import type { Query, QueryClient } from '@tanstack/react-query';

/**
 * "last data" for offline: the successful query results are mirrored to IndexedDB, scoped by user id, and restored at start.
 * Only data lists are kept (no auth tokens: those live in the Supabase session store). Wiped on sign-out.
 */
const DB = 'expense-cache', STORE = 'kv';
const open = (f: IDBFactory) => new Promise<IDBDatabase>((res, rej) => { const r = f.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore(STORE); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const tx = async <T,>(f: IDBFactory, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) => {
  const db = await open(f);
  return new Promise<T>((res, rej) => { const t = db.transaction(STORE, mode); const rq = run(t.objectStore(STORE)); t.oncomplete = () => { db.close(); res(rq.result); }; t.onerror = () => rej(t.error); });
};

export function idbPersister(userId: string, factory: IDBFactory = indexedDB): Persister {
  const key = `rq:${userId}`;
  return {
    persistClient: async (c: PersistedClient) => { await tx(factory, 'readwrite', (s) => s.put(c, key)); },
    restoreClient: async () => (await tx(factory, 'readonly', (s) => s.get(key) as IDBRequest<PersistedClient | undefined>)),
    removeClient: async () => { await tx(factory, 'readwrite', (s) => s.delete(key)); },
  };
}

const KEEP = new Set(['tx', 'balances', 'categories', 'settings', 'currencies', 'rates', 'accounts', 'accountTypes', 'enabledCurrencies']);
export const shouldPersist = (q: Pick<Query, 'queryKey' | 'state'>): boolean => q.state.status === 'success' && KEEP.has(String(q.queryKey[0]));
export const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

/** restore (await it before the first render) then keep saving; returns the stop function */
export async function startPersistence(client: QueryClient, userId: string, buster: string, factory: IDBFactory = indexedDB): Promise<() => void> {
  const inner = idbPersister(userId, factory);
  // once stopped (sign-out) a save that is still in flight must NOT land after the wipe: it would leave the previous user's data on the device
  let stopped = false;
  const persister: Persister = { ...inner, persistClient: async (c) => { if (!stopped) await inner.persistClient(c); } };
  try { await persistQueryClientRestore({ queryClient: client, persister, maxAge: CACHE_MAX_AGE, buster }); } catch { /* a bad cache must never block the app */ }
  const off = persistQueryClientSubscribe({ queryClient: client, persister, buster, dehydrateOptions: { shouldDehydrateQuery: shouldPersist } });
  return () => { stopped = true; off(); };
}
export const clearPersisted = (userId: string, factory: IDBFactory = indexedDB) => idbPersister(userId, factory).removeClient();

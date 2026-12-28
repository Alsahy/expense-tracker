// Session storage adapter for supabase-js: localStorage when it works, memory otherwise
// (private mode / blocked storage). Asks the browser not to evict the data.
export interface SessionStorageLike {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export function createSessionStorage(
  backing: Storage | undefined = typeof localStorage === 'undefined' ? undefined : safeLocal(),
): SessionStorageLike {
  const memory = new Map<string, string>();
  return {
    getItem(k) {
      try { if (backing) return backing.getItem(k); } catch { /* fall through */ }
      return memory.get(k) ?? null;
    },
    setItem(k, v) {
      try { if (backing) { backing.setItem(k, v); return; } } catch { /* fall through */ }
      memory.set(k, v);
    },
    removeItem(k) {
      try { backing?.removeItem(k); } catch { /* ignore */ }
      memory.delete(k);
    },
  };
}

function safeLocal(): Storage | undefined {
  try {
    const t = '__probe__';
    localStorage.setItem(t, '1');
    localStorage.removeItem(t);
    return localStorage;
  } catch { return undefined; }
}

/** best effort: stops the browser from clearing the long-lived session under storage pressure */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) return await navigator.storage.persist();
  } catch { /* ignore */ }
  return false;
}

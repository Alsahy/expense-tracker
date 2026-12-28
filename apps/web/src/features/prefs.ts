// "Remember the last source and category" so the next entry needs the fewest taps.
export type PrefKind = 'expense' | 'income' | 'transfer';
export interface LastUsed { accountId?: string; categoryId?: string; toAccountId?: string }
export type PrefsMap = Partial<Record<PrefKind, LastUsed>>;

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }
const KEY = 'last-used.v1';

const safeStore = (): KV | undefined => { try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; } };

export function loadPrefs(store: KV | undefined = safeStore()): PrefsMap {
  try { const s = store?.getItem(KEY); return s ? (JSON.parse(s) as PrefsMap) : {}; } catch { return {}; }
}
export function savePrefs(kind: PrefKind, v: LastUsed, store: KV | undefined = safeStore()): void {
  try { store?.setItem(KEY, JSON.stringify({ ...loadPrefs(store), [kind]: { ...loadPrefs(store)[kind], ...v } })); } catch { /* ignore */ }
}

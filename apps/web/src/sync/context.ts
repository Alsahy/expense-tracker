import { createContext, useContext, useSyncExternalStore } from 'react';
import type { SyncEngine, SyncStatus } from './engine';
import type { RealtimeState } from './realtime';

export interface SyncCtx { engine: SyncEngine; realtime: RealtimeState | 'off'; refreshAll: () => Promise<void> }
export const SyncContext = createContext<SyncCtx | null>(null);

export const useSyncOptional = (): SyncCtx | null => useContext(SyncContext);
export function useSync(): SyncCtx { const v = useContext(SyncContext); if (!v) throw new Error('SyncProvider missing'); return v; }

const EMPTY: SyncStatus = { online: true, syncing: false, pending: 0, failed: 0, lastSyncAt: null, rev: 0 };
const noSub = () => () => undefined;
/** live status (works without a provider: always "online, nothing pending") */
export function useSyncStatus(): SyncStatus {
  const s = useSyncOptional();
  return useSyncExternalStore(s ? s.engine.subscribe : noSub, s ? s.engine.getStatus : () => EMPTY);
}

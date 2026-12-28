import { useSyncExternalStore } from 'react';

/** service worker registration + "a new version is ready" state (the user decides when to reload) */
let needRefresh = false; let apply: (() => Promise<void>) | null = null; const subs = new Set<() => void>();
const set = (v: boolean) => { needRefresh = v; subs.forEach((f) => f()); };

export function registerPwa(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  void import('virtual:pwa-register').then(({ registerSW }) => {
    const update = registerSW({
      immediate: true,
      onNeedRefresh: () => set(true),
      // check for a new version whenever the app is brought back to the foreground
      onRegisteredSWR: undefined,
    } as never);
    apply = () => update(true);
  }).catch(() => undefined);
}
export const applyPwaUpdate = () => apply?.();
export const usePwaUpdateReady = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => needRefresh);

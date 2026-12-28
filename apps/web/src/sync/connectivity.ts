export interface Connectivity { isOnline(): boolean; subscribe(cb: () => void): () => void }

/** the browser's own online/offline signal (the engine additionally learns from failed requests, because "online" can still mean "no server") */
export const browserConnectivity: Connectivity = {
  isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
  subscribe: (cb) => {
    window.addEventListener('online', cb); window.addEventListener('offline', cb);
    return () => { window.removeEventListener('online', cb); window.removeEventListener('offline', cb); };
  },
};

/** test / demo double */
export function manualConnectivity(initial = true) {
  let on = initial; const subs = new Set<() => void>();
  return { isOnline: () => on, subscribe: (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; }, set(v: boolean) { on = v; subs.forEach((f) => f()); } };
}

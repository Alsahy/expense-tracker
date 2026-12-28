import type { SupabaseClient } from '@supabase/supabase-js';

export type RealtimeState = 'connecting' | 'live' | 'down';
export interface RealtimeSource {
  /** `onEvent(table)` for every change the user's RLS lets through; returns the unsubscribe */
  subscribe(onEvent: (table: string) => void, onState: (s: RealtimeState) => void): () => void;
}
export const REALTIME_TABLES = ['transactions', 'accounts', 'categories', 'category_budgets', 'exchange_rates', 'user_settings'] as const;

export function supabaseRealtime(sb: SupabaseClient, userId: string): RealtimeSource {
  return {
    subscribe(onEvent, onState) {
      let ch = sb.channel(`sync:${userId}`);
      for (const table of REALTIME_TABLES) {
        // the filter is a bandwidth optimisation; RLS is what actually guarantees we only receive our own rows
        ch = ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: `user_id=eq.${userId}` }, () => onEvent(table));
      }
      onState('connecting');
      ch.subscribe((status) => onState(status === 'SUBSCRIBED' ? 'live' : status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED' ? 'down' : 'connecting'));
      return () => { void sb.removeChannel(ch); };
    },
  };
}

/** in-memory double: `emit('transactions')` plays a change coming from another device */
export function fakeRealtime() {
  const subs = new Set<{ e: (t: string) => void; s: (st: RealtimeState) => void }>();
  return {
    source: { subscribe: (e, s) => { const o = { e, s }; subs.add(o); s('live'); return () => { subs.delete(o); }; } } as RealtimeSource,
    emit: (table: string) => subs.forEach((o) => o.e(table)),
    state: (st: RealtimeState) => subs.forEach((o) => o.s(st)),
    get subscribers() { return subs.size; },
  };
}

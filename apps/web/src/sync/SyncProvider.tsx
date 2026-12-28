import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Connectivity } from './connectivity';
import type { SyncEngine } from './engine';
import { SyncContext, type SyncCtx } from './context';
import type { RealtimeSource, RealtimeState } from './realtime';
import { keys } from '@/data/queries';
import { useToast } from '@/ui/toast';

/** re-fetch what changed; the just-sent ops stop being overlaid only after the fresh server data is in */
export async function refreshAfterSync(qc: QueryClient, engine: SyncEngine) {
  await Promise.all([qc.invalidateQueries({ queryKey: ['tx'] }), qc.invalidateQueries({ queryKey: keys.balances })]);   // reports + accounts balances live under keys.balances
  engine.ack();
}

const TABLE_KEYS: Record<string, readonly (readonly unknown[])[]> = {
  transactions: [['tx'], keys.balances],
  accounts: [keys.balances, ['accounts'], ['tx']],
  categories: [keys.categories, ['tx'], keys.balances],
  category_budgets: [keys.balances],
  exchange_rates: [keys.rates, keys.balances],
  user_settings: [keys.settings, keys.balances],
};

export function SyncProvider({ engine, connectivity, realtime, debounceMs = 250, children }: {
  engine: SyncEngine; connectivity: Connectivity; realtime?: RealtimeSource; debounceMs?: number; children: ReactNode;
}) {
  const qc = useQueryClient();
  const [rt, setRt] = useState<RealtimeState | 'off'>(realtime ? 'connecting' : 'off');
  const wasLive = useRef(false);

  // a successful background sync => refresh screens
  const toast = useToast();
  useEffect(() => engine.onSynced((sent, background) => {
    void refreshAfterSync(qc, engine);
    if (background) toast.show({ text: sent === 1 ? 'اتزامنت عملية كانت معلّقة ✓' : `اتزامنت ${sent} عمليات كانت معلّقة ✓`, tone: 'info' }, 5000);
  }), [engine, qc, toast]);

  // connectivity: tell the engine, and on "back online" pull everything we may have missed
  useEffect(() => {
    let prev = connectivity.isOnline();
    return connectivity.subscribe(() => {
      const now = connectivity.isOnline();
      engine.connectivityChanged();
      if (now && !prev) void qc.invalidateQueries();
      prev = now;
    });
  }, [connectivity, engine, qc]);

  // realtime: another device wrote => refresh the matching queries (debounced: a split payment = several rows = one refresh)
  useEffect(() => {
    if (!realtime) return;
    const dirty = new Set<string>(); let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      timer = null;
      const batch = [...dirty]; dirty.clear();
      for (const t of batch) for (const k of TABLE_KEYS[t] ?? []) void qc.invalidateQueries({ queryKey: k as unknown[] });
    };
    const off = realtime.subscribe(
      (table) => { dirty.add(table); timer ??= setTimeout(run, debounceMs); },
      (s) => {
        setRt(s);
        if (s === 'live') { if (wasLive.current) void qc.invalidateQueries(); wasLive.current = true; void engine.flush(); }   // reconnected: events in between were missed
      },
    );
    return () => { off(); if (timer) clearTimeout(timer); };
  }, [realtime, qc, engine, debounceMs]);

  const value = useMemo<SyncCtx>(() => ({ engine, realtime: rt, refreshAll: () => refreshAfterSync(qc, engine) }), [engine, rt, qc]);
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}


import { vi } from 'vitest';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ActionsProvider } from '@/data/actions';
import { useAppContext } from '@/data/queries';
import { ServicesProvider } from '@/data/services';
import type { TxRow } from '@/data/summary';
import { AddSheet } from '@/features/add/AddSheet';
import { ToastProvider } from '@/ui/toast';
import { createFakeBackend, type FakeOptions } from './fakeRepos';
import { manualConnectivity } from '@/sync/connectivity';
import { createSyncEngine } from '@/sync/engine';
import { MemoryQueueStore } from '@/sync/queueStore';
import { fakeRealtime } from '@/sync/realtime';
import { SyncProvider } from '@/sync/SyncProvider';
import { AppError } from '@expense/shared';

/** an app instance's sync layer on test doubles: `offline()` = no connection (reads AND writes fail), `online()` = back */
export function createTestSync(backend: ReturnType<typeof createFakeBackend>, userId = 'test-user', store = new MemoryQueueStore()) {
  onlineManager.setOnline(true);                 // a previous test may have ended "offline"
  const net = manualConnectivity(true); const rt = fakeRealtime();
  const timers: { fn: () => void; ms: number }[] = [];
  const engine = createSyncEngine({
    userId, store, isOnline: () => net.isOnline(),
    send: async (op) => { if (!net.isOnline()) throw new AppError('network'); return op.mode === 'split' ? backend.services.repos.transactions.createSplit(op.input as never) : backend.services.repos.transactions.create(op.input as never); },
    schedule: (fn, ms) => { const t = { fn, ms }; timers.push(t); return () => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }; },
  });
  return {
    store, net, rt, engine, timers,
    offline: () => { backend.state.down = true; onlineManager.setOnline(false); net.set(false); },
    online: () => { backend.state.down = false; onlineManager.setOnline(true); net.set(true); },
    /** the browser still says "online" but the server cannot be reached (captive portal, outage) */
    serverDown: (v: boolean) => { backend.state.down = v; },
  };
}
export type TestSync = ReturnType<typeof createTestSync>;

export const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });

export function AppProviders({ backend, client, sync, children }: { backend: ReturnType<typeof createFakeBackend>; client: QueryClient; sync?: TestSync; children: ReactNode }) {
  const inner = <ActionsProvider>{children}</ActionsProvider>;
  return (
    <QueryClientProvider client={client}>
      <ServicesProvider value={backend.services}>
        <ToastProvider>{sync ? <SyncProvider engine={sync.engine} connectivity={sync.net} realtime={sync.rt.source} debounceMs={10}>{inner}</SyncProvider> : inner}</ToastProvider>
      </ServicesProvider>
    </QueryClientProvider>
  );
}

function SheetHost({ onClose, editing }: { onClose: () => void; editing?: () => TxRow | undefined }) {
  const { ctx } = useAppContext();
  if (!ctx) return <p>loading</p>;
  return <AddSheet ctx={ctx} onClose={onClose} editing={editing?.()} />;
}

export async function renderAddSheet(o: FakeOptions & { editId?: string; keepStorage?: boolean } = {}) {
  if (!o.keepStorage) localStorage.clear();
  const backend = createFakeBackend(o);
  const client = makeClient();
  const sync = createTestSync(backend);
  const onClose = vi.fn();
  const user = userEvent.setup();
  const editing = o.editId ? () => backend.state.txs.find((t) => t.id === o.editId) as TxRow : undefined;
  const utils = render(<AppProviders backend={backend} client={client} sync={sync}><SheetHost onClose={onClose} editing={editing} /></AppProviders>);
  await utils.findByRole('dialog');
  return { ...utils, backend, client, onClose, user, sync };
}

import { App } from '@/App';
import type { RefreshFn } from '@/features/accounts/CurrenciesSheet';

/** the whole app on the in-memory backend, for screen-level tests */
export async function renderApp(o: FakeOptions & { refreshRates?: RefreshFn; onSignOut?: () => void } = {}) {
  localStorage.clear();
  const { refreshRates, onSignOut, ...fake } = o;
  const backend = createFakeBackend(fake);
  const client = makeClient();
  const sync = createTestSync(backend);
  const user = userEvent.setup();
  const utils = render(<AppProviders backend={backend} client={client} sync={sync}><App {...(refreshRates ? { refreshRates } : {})} {...(onSignOut ? { onSignOut } : {})} /></AppProviders>);
  await utils.findByRole('button', { name: 'إضافة معاملة' });
  return { ...utils, backend, client, user, sync };
}

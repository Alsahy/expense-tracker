import { StrictMode, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { AppError, toAppError } from '@expense/shared';
import './index.css';
import { App } from './App';
import { createAuthService, readStoredSession, type AuthService } from './api/auth';
import { createAppSupabaseClient } from './api/client';
import { readEnv } from './api/env';
import { createRepositories, createExchangeRateService, OpenErApiProvider } from './api/repositories';
import { ActionsProvider } from './data/actions';
import { defaultIds, ServicesProvider, type AppServices } from './data/services';
import { AuthScreen } from './features/AuthScreen';
import { LoadingBlock, ErrorBox } from './ui/states';
import { ToastProvider } from './ui/toast';
import { browserConnectivity, manualConnectivity } from './sync/connectivity';
import { createSyncEngine, type SyncEngine } from './sync/engine';
import { clearPersisted, startPersistence } from './sync/persist';
import { IdbQueueStore, MemoryQueueStore } from './sync/queueStore';
import { supabaseRealtime, type RealtimeSource } from './sync/realtime';
import { SyncProvider } from './sync/SyncProvider';
import { registerPwa } from './sync/registerPwa';
import { UpdateBanner } from './sync/UpdateBanner';

const makeClient = () => new QueryClient({ defaultOptions: { queries: { retry: (n, e) => toAppError(e).retryable && n < 2, refetchOnWindowFocus: true }, mutations: { retry: false } } });
const kv = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };

function Shell({ services, client, children }: { services: AppServices; client: QueryClient; children: React.ReactNode }) {
  return <QueryClientProvider client={client}><ServicesProvider value={services}><ToastProvider>{children}</ToastProvider></ServicesProvider></QueryClientProvider>;
}

const APP_BUILD = String(import.meta.env.VITE_APP_BUILD ?? 'dev');
const seededFlag = (uid: string) => `expense.seeded.${uid}`;

function Gate({ auth, services, client, realtimeFor }: { auth: AuthService; services: AppServices; client: QueryClient; realtimeFor: (uid: string) => RealtimeSource }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [seedError, setSeedError] = useState<unknown>(null);
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    void auth.getSession().then(setSession).catch(() => setSession(null));
    return auth.onAuthChange((_e, s) => setSession(s));
  }, [auth]);
  const uid = session?.user.id ?? null;
  const [engine, setEngine] = useState<SyncEngine | null>(null);
  const stopPersistRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!uid) { setReady(null); setEngine(null); return; }
    setSeedError(null);
    let stop: (() => void) | null = null, dead = false;
    stopPersistRef.current = () => { stop?.(); stop = null; };
    const eng = createSyncEngine({
      userId: uid, store: new IdbQueueStore(), isOnline: browserConnectivity.isOnline,
      send: (op) => (op.mode === 'split' ? services.repos.transactions.createSplit(op.input as never) : services.repos.transactions.create(op.input as never)),
    });
    (async () => {
      // last data first (so an offline start shows something), then the seeding check: skipped when this device already did it once
      stop = await startPersistence(client, uid, APP_BUILD);
      if (dead) return;
      let seeded = false; try { seeded = localStorage.getItem(seededFlag(uid)) === '1'; } catch { /* ignore */ }
      if (seeded) { void Promise.resolve(auth.ensureSeeded()).catch(() => undefined); }
      else { await auth.ensureSeeded(); try { localStorage.setItem(seededFlag(uid), '1'); } catch { /* ignore */ } }
      if (!dead) { setEngine(eng); setReady(uid); }
    })().catch((e) => { if (!dead) setSeedError(e); });
    return () => { dead = true; stop?.(); eng.dispose(); };
  }, [auth, uid, client, services]);
  const refreshRates = useMemo(() => (ccys: string[], base: string, o?: { force?: boolean }) => createExchangeRateService({ provider: new OpenErApiProvider(), repo: services.repos.exchangeRates, store: kv, baseCurrency: base, currencies: () => ccys }).refresh(o), [services]);

  if (session === undefined) return <main className="mx-auto max-w-sm p-6"><LoadingBlock /></main>;
  if (!session) return <AuthScreen auth={auth} />;
  if (seedError) return <main className="mx-auto max-w-sm p-6"><ErrorBox error={seedError} onRetry={() => setSeedError(null)} /></main>;
  if (ready !== uid || !engine) return <main className="mx-auto max-w-sm p-6"><LoadingBlock label="بنجهّز حسابك" /></main>;
  return (
    <SyncProvider engine={engine} connectivity={browserConnectivity} realtime={realtimeFor(uid!)}>
      <ActionsProvider><UpdateBanner /><App refreshRates={refreshRates} onSignOut={async () => { await auth.signOut(); stopPersistRef.current?.(); await Promise.resolve(clearPersisted(uid!)).catch(() => undefined); client.clear(); }} /></ActionsProvider>
    </SyncProvider>
  );
}
import { initMonitoring } from './monitoring';
import { AppErrorBoundary } from './ui/AppErrorBoundary';
import { EnvBanner } from './ui/EnvBanner';

async function boot() {
  registerPwa();
  const APP_ENV = String(import.meta.env.VITE_APP_ENV ?? 'prod');
  void initMonitoring({ dsn: import.meta.env.VITE_SENTRY_DSN as string | undefined, environment: APP_ENV, release: String(import.meta.env.VITE_RELEASE ?? APP_BUILD) });
  const root0 = createRoot(document.getElementById('root')!);
  // every render goes through the error boundary (no blank screen on a crash) and, outside production, shows an unmistakable banner
  const root = { render: (n: ReactNode) => root0.render(<AppErrorBoundary>{APP_ENV !== 'prod' && <EnvBanner env={APP_ENV} />}{n}</AppErrorBoundary>) };
  if (APP_ENV !== 'prod') document.title = `[${APP_ENV}] ${document.title}`;
  const demo = (import.meta.env.DEV || import.meta.env.VITE_DEMO === '1') && new URLSearchParams(location.search).has('demo');
  const client = makeClient();
  try {
    if (demo) {
      const { createFakeBackend } = await import('./testing/fakeRepos');
      const { services } = createFakeBackend({ withData: true, latencyMs: 450 });
      const net = manualConnectivity(true);
      const engine = createSyncEngine({ userId: 'demo', store: new MemoryQueueStore(), isOnline: () => net.isOnline(),
        send: (op) => (op.mode === 'split' ? services.repos.transactions.createSplit(op.input as never) : services.repos.transactions.create(op.input as never)) });
      (window as unknown as { __demoNet: typeof net }).__demoNet = net;       // lets you try offline mode in the demo: __demoNet.set(false)
      root.render(<StrictMode><Shell services={services} client={client}><SyncProvider engine={engine} connectivity={net}><ActionsProvider><App demo /></ActionsProvider></SyncProvider></Shell></StrictMode>);
      return;
    }
    const env = readEnv(import.meta.env as Record<string, string | boolean | undefined>);
    const sb = createAppSupabaseClient(env);
    const auth = createAuthService(sb, { redirectTo: location.origin, offlineSession: () => readStoredSession(localStorage) });
    const services: AppServices = { repos: createRepositories(sb), newId: defaultIds, now: () => new Date() };
    root.render(<StrictMode><Shell services={services} client={client}><Gate auth={auth} services={services} client={client} realtimeFor={(uid) => supabaseRealtime(sb, uid)} /></Shell></StrictMode>);
  } catch (e) {
    const err = e instanceof AppError ? e : toAppError(e);
    root.render(<main className="mx-auto max-w-sm p-6"><ErrorBox error={err.code === 'config' ? new AppError('config', { messageAr: 'إعدادات الاتصال ناقصة. راجع ملف .env (انسخ .env.example).' }) : err} /></main>);
  }
}
void boot();

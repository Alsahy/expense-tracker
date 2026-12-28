import type * as SentryTypes from '@sentry/browser';
import { AppError } from '@expense/shared';

/**
 * Error monitoring (Sentry free tier), built for a FINANCIAL app: it must learn that something broke WITHOUT learning anything about the money.
 *  - off unless VITE_SENTRY_DSN is set (dev machines, tests and forks send nothing)
 *  - no user / IP / cookies / request bodies / breadcrumbs with element text; no performance tracing, no session replay
 *  - numbers, e-mails and ids are masked inside messages (a DB error can quote a value)
 *  - expected failures (offline, validation, auth, conflicts) are not errors: only genuine bugs are reported
 *  - at most MAX_EVENTS per page session so a render loop cannot burn the free quota
 */
export const MAX_EVENTS = 20;
const EXPECTED_CODES = new Set(['network', 'validation', 'unauthenticated', 'not_authenticated', 'forbidden', 'conflict', 'version_conflict', 'rate_limited', 'config']);
const NOISE = [/ResizeObserver loop/i, /Failed to fetch/i, /NetworkError/i, /Load failed/i, /AbortError/i, /ChunkLoadError|Failed to fetch dynamically imported module/i, /Non-Error promise rejection captured/i];

export const maskText = (s: string): string => s
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
  .replace(/eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/g, '<token>')
  .replace(/\d[\d.,٠-٩]*/g, '<n>')
  .slice(0, 400);

const pathOnly = (u: string): string => { try { return new URL(u, 'http://x').pathname; } catch { return '<url>'; } };

/** true when the error is an expected, user-facing condition rather than a bug */
export function isExpected(e: unknown): boolean {
  if (e instanceof AppError) return EXPECTED_CODES.has(e.code);
  const msg = e instanceof Error ? e.message : String(e);
  return NOISE.some((re) => re.test(msg));
}

/** the last line of defence before anything leaves the browser: returns null to drop the event */
export function scrubEvent<T extends SentryTypes.ErrorEvent>(event: T): T | null {
  const first = event.exception?.values?.[0];
  if (isExpected(new Error(first?.value ?? event.message ?? ''))) return null;
  delete event.user; delete event.request; delete event.contexts?.geolocation;
  event.server_name = undefined; event.extra = undefined;
  event.breadcrumbs = (event.breadcrumbs ?? []).filter((b) => b.category === 'navigation').map((b) => ({ category: 'navigation', timestamp: b.timestamp, data: { to: pathOnly(String((b.data as { to?: string } | undefined)?.to ?? '')) } }));
  if (event.message) event.message = maskText(event.message);
  for (const v of event.exception?.values ?? []) if (v.value) v.value = maskText(v.value);
  event.tags = { app_env: event.tags?.app_env, release: event.tags?.release };
  return event;
}

type SentryModule = typeof SentryTypes;
let Sentry: SentryModule | null = null;          // loaded lazily: users without a DSN (and every test) never download the SDK
let sent = 0;
let enabled = false;
export const monitoringEnabled = () => enabled;

export async function initMonitoring(opts: { dsn?: string; environment: string; release: string }): Promise<boolean> {
  if (!opts.dsn) return false;
  try { Sentry = await import('@sentry/browser'); } catch { return false; }       // blocked / offline: the app works without monitoring
  Sentry.init({
    dsn: opts.dsn, environment: opts.environment, release: opts.release,
    tracesSampleRate: 0, maxBreadcrumbs: 10, attachStacktrace: true,
    defaultIntegrations: false,
    integrations: [Sentry.globalHandlersIntegration(), Sentry.dedupeIntegration(), Sentry.linkedErrorsIntegration(), Sentry.browserApiErrorsIntegration()],
    beforeBreadcrumb: (b) => (b.category === 'navigation' ? b : null),
    beforeSend: (event) => (++sent > MAX_EVENTS ? null : scrubEvent(event)),
  });
  Sentry.setTag('app_env', opts.environment); Sentry.setTag('release', opts.release);
  enabled = true;
  return true;
}

/** for code that CATCHES an error but should still tell us (render crashes, failed background jobs) */
export function reportError(e: unknown, where: string): void {
  const S = Sentry;
  if (!enabled || !S || isExpected(e)) return;
  S.withScope((s) => { s.setTag('where', where); S.captureException(e); });
}

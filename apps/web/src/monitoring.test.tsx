import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@expense/shared';
import { isExpected, maskText, scrubEvent, initMonitoring, monitoringEnabled } from './monitoring';
import * as mon from './monitoring';
import { AppErrorBoundary } from './ui/AppErrorBoundary';
import { EnvBanner } from './ui/EnvBanner';
import { cspFor, headersFile } from '../csp';

describe('monitoring privacy', () => {
  it('masks emails, ids, tokens and numbers', () => {
    const m = maskText('x a@b.com 3f2a1c9e-1111-2222-3333-444455556666 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3.abcdefg 1250.50');
    expect(m).not.toMatch(/a@b\.com|3f2a1c9e|eyJ|1250/);
    expect(m).toContain('<email>'); expect(m).toContain('<n>');
  });
  it('drops network noise, keeps real bugs', () => {
    expect(isExpected(new Error('Failed to fetch'))).toBe(true);
    expect(isExpected(new TypeError('x is undefined'))).toBe(false);
    expect(isExpected(new AppError('network' as never, { message: 'x' }))).toBe(true);
  });
  it('scrubs user, request, extras, non-navigation breadcrumbs and numbers', () => {
    const ev = scrubEvent({
      type: undefined, user: { email: 'a@b.com' }, request: { url: 'http://x', cookies: { a: '1' } }, extra: { amount: 500 },
      exception: { values: [{ value: 'bad amount 500 for a@b.com' }] },
      breadcrumbs: [{ category: 'ui.click', message: 'Salary 9000' }, { category: 'navigation', data: { to: '/tx/123?x=1' } }],
      tags: { app_env: 'prod', release: 'abc', secret: 'z' },
    } as never) as unknown as Record<string, any>;
    expect(ev.user).toBeUndefined(); expect(ev.request).toBeUndefined(); expect(ev.extra).toBeUndefined();
    expect(ev.exception.values[0].value).not.toMatch(/500|a@b/);
    expect(ev.breadcrumbs).toHaveLength(1); expect(ev.breadcrumbs[0].data.to).toBe('/tx/123');
    expect(Object.keys(ev.tags).sort()).toEqual(['app_env', 'release']);
    expect(JSON.stringify(ev)).not.toMatch(/9000/);
  });
  it('is off (and loads nothing) without a DSN', async () => {
    expect(await initMonitoring({ environment: 'prod', release: 'x' })).toBe(false);
    expect(monitoringEnabled()).toBe(false);
  });
});

describe('error boundary + env banner', () => {
  afterEach(() => vi.restoreAllMocks());
  it('shows the Arabic fallback instead of a blank screen and reports once', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const spy = vi.spyOn(mon, 'reportError').mockImplementation(() => undefined);
    const Boom = () => { throw new Error('boom'); };
    render(<AppErrorBoundary><Boom /></AppErrorBoundary>);
    expect(screen.getByRole('alert').textContent).toContain('حصلت مشكلة غير متوقعة');
    expect(screen.getByRole('button', { name: 'تحديث الصفحة' })).toBeTruthy();
    expect(spy).toHaveBeenCalled();
  });
  it('renders children normally when nothing fails', () => {
    render(<AppErrorBoundary><p>ok</p></AppErrorBoundary>);
    expect(screen.getByText('ok')).toBeTruthy();
  });
  it('banner names the environment', () => {
    render(<EnvBanner env="dev" />);
    expect(screen.getByRole('note').textContent).toContain('dev');
  });
});

describe('CSP / _headers', () => {
  it('header CSP adds frame-ancestors and the Sentry origin; meta CSP does not', () => {
    const dsn = 'https://k@o1.ingest.sentry.io/2';
    const h = cspFor('https://abcd.supabase.co', { sentryDsn: dsn, asHeader: true });
    expect(h).toContain("frame-ancestors 'none'"); expect(h).toContain('https://o1.ingest.sentry.io');
    expect(cspFor('https://abcd.supabase.co')).not.toContain('frame-ancestors');
    expect(cspFor('https://abcd.supabase.co', { sentryDsn: 'not a url' })).not.toContain('sentry');
  });
  it('_headers has HSTS, nosniff, no-cache shell and immutable assets', () => {
    const f = headersFile("default-src 'self'");
    for (const s of ['Strict-Transport-Security', 'X-Content-Type-Options: nosniff', 'X-Frame-Options: DENY', '/assets/*', 'immutable', '/sw.js']) expect(f).toContain(s);
  });
});

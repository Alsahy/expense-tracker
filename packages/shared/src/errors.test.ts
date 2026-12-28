import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AppError, ERROR_CODES, MESSAGES_AR, mapAuthError, mapPostgrestError, toAppError, validationIssues,
} from './errors';

describe('error catalogue', () => {
  it('every code has an Arabic message', () => {
    for (const c of ERROR_CODES) {
      expect(MESSAGES_AR[c], c).toBeTruthy();
      expect(MESSAGES_AR[c], c).toMatch(/[؀-ۿ]/);
    }
  });
});

describe('mapPostgrestError', () => {
  it('maps the stable prefixes raised by the SQL triggers/RPCs', () => {
    const e = mapPostgrestError({ code: '23514', message: 'currency_mismatch: transaction in USD but account is EGP' });
    expect(e.code).toBe('currency_mismatch');
    expect(e.messageAr).toBe(MESSAGES_AR.currency_mismatch);
    const f = mapPostgrestError({ code: 'P0002', message: 'fx_rate_missing: no USD -> EGP rate on or before 2026-11-27' });
    expect(f.code).toBe('fx_rate_missing');
  });

  it('CONTRACT: every error prefix used in the SQL migrations is understood', () => {
    const dir = join(__dirname, '../../../supabase/migrations');
    const prefixes = new Set<string>();
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
      const sql = readFileSync(join(dir, f), 'utf8');
      for (const m of sql.matchAll(/raise exception '([a-z][a-z0-9_]*):/g)) prefixes.add(m[1]!);
    }
    expect(prefixes.size).toBeGreaterThan(20);
    for (const p of prefixes) {
      expect(mapPostgrestError({ message: `${p}: details` }).code, p).toBe(p);
    }
  });

  it('falls back to SQLSTATE', () => {
    expect(mapPostgrestError({ code: '23505', message: 'duplicate key' }).code).toBe('duplicate');
    expect(mapPostgrestError({ code: '23503', message: 'fk' }).code).toBe('reference');
    expect(mapPostgrestError({ code: '23514', message: 'check' }).code).toBe('validation');
    expect(mapPostgrestError({ code: '42501', message: 'rls' }).code).toBe('forbidden');
    expect(mapPostgrestError({ code: '28000', message: 'x' }).code).toBe('not_authenticated');
    expect(mapPostgrestError({ code: 'PGRST116', message: 'no rows' }).code).toBe('not_found');
    expect(mapPostgrestError({ code: 'PGRST301', message: 'jwt' }).code).toBe('unauthorized');
    expect(mapPostgrestError({ code: '', message: 'JWT expired' }).code).toBe('unauthorized');
  });

  it('detects connectivity problems and marks them retryable', () => {
    for (const message of ['TypeError: Failed to fetch', 'TypeError: fetch failed', 'NetworkError when attempting to fetch resource.', 'Load failed']) {
      const e = mapPostgrestError({ code: '', message });
      expect(e.code, message).toBe('network');
      expect(e.retryable).toBe(true);
    }
  });

  it('unknown errors stay unknown but keep the cause', () => {
    const raw = { code: 'XX999', message: 'weird' };
    const e = mapPostgrestError(raw);
    expect(e.code).toBe('unknown');
    expect(e.cause).toBe(raw);
    expect(mapPostgrestError(null).code).toBe('unknown');
  });
});

describe('mapAuthError', () => {
  it.each([
    [{ code: 'invalid_credentials', message: 'Invalid login credentials', status: 400 }, 'invalid_credentials'],
    [{ code: 'email_not_confirmed', message: 'x', status: 400 }, 'email_not_confirmed'],
    [{ code: 'otp_expired', message: 'x', status: 403 }, 'otp_expired'],
    [{ code: 'weak_password', message: 'x', status: 422 }, 'weak_password'],
    [{ code: 'user_already_exists', message: 'x', status: 422 }, 'user_exists'],
    [{ code: 'over_email_send_rate_limit', message: 'x', status: 429 }, 'rate_limited'],
    [{ message: 'slow down', status: 429 }, 'rate_limited'],
    [{ code: 'session_not_found', message: 'x', status: 403 }, 'unauthorized'],
    [{ code: 'signup_disabled', message: 'x', status: 422 }, 'forbidden'],
    [{ message: 'Invalid login credentials', status: 400 }, 'invalid_credentials'],
    [{ message: 'Token has expired or is invalid', status: 403 }, 'otp_expired'],
    [{ name: 'AuthRetryableFetchError', message: 'fetch failed', status: 0 }, 'network'],
    [{ message: 'something else', status: 500 }, 'unknown'],
  ])('%j -> %s', (err, code) => {
    expect(mapAuthError(err).code).toBe(code);
  });
});

describe('toAppError', () => {
  it('passes AppError through, normalises everything else', () => {
    const a = new AppError('not_found');
    expect(toAppError(a)).toBe(a);
    expect(toAppError(new TypeError('fetch failed')).code).toBe('network');
    expect(toAppError('boom').code).toBe('unknown');
    expect(toAppError(new Error('plain')).code).toBe('unknown');
    expect(toAppError({ code: '23505', message: 'dup' }).code).toBe('duplicate');
  });

  it('turns a ZodError into a validation error with the first Arabic message', () => {
    const schema = z.object({ a: z.number({ required_error: 'الحقل a مطلوب' }) });
    const r = schema.safeParse({});
    expect(r.success).toBe(false);
    if (r.success) return;
    const e = toAppError(r.error);
    expect(e.code).toBe('validation');
    expect(e.messageAr).toBe('الحقل a مطلوب');
    expect(validationIssues(e)).toEqual([{ path: 'a', message: 'الحقل a مطلوب' }]);
  });

  it('AppError.is narrows by code', () => {
    const e = new AppError('duplicate');
    expect(AppError.is(e)).toBe(true);
    expect(AppError.is(e, 'duplicate')).toBe(true);
    expect(AppError.is(e, 'network')).toBe(false);
    expect(AppError.is(new Error('x'))).toBe(false);
    expect(validationIssues(new Error('x'))).toEqual([]);
  });
});

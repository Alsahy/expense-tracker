import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@expense/shared';
import { createAuthService } from './auth';
import { createMockAuth } from './testing/mockSupabase';

const E = 'me@example.com';
describe('auth service', () => {
  it('signs in with password (e-mail trimmed/lower-cased)', async () => {
    const m = createMockAuth();
    const s = await createAuthService(m.client).signInWithPassword({ email: '  Me@Example.com ', password: 'secret12' });
    expect(s.user.email).toBe(E);
    expect(m.calls[0]).toEqual({ fn: 'signInWithPassword', args: [{ email: E, password: 'secret12' }] });
  });

  it('wrong password -> Arabic invalid_credentials', async () => {
    const m = createMockAuth({ signInWithPassword: { data: { session: null, user: null }, error: { code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' } } });
    const err = await createAuthService(m.client).signInWithPassword({ email: E, password: 'secret12' }).catch((e) => e);
    expect(AppError.is(err, 'invalid_credentials')).toBe(true);
    expect(err.messageAr).toMatch(/الإيميل أو كلمة السر/);
  });

  it('validates before any network call', async () => {
    const m = createMockAuth(); const a = createAuthService(m.client);
    expect(AppError.is(await a.signUp({ email: E, password: '123' }).catch((e) => e), 'validation')).toBe(true);
    expect(AppError.is(await a.requestEmailCode({ email: 'bad' }).catch((e) => e), 'validation')).toBe(true);
    expect(AppError.is(await a.verifyEmailCode({ email: E, token: '12' }).catch((e) => e), 'validation')).toBe(true);
    expect(m.calls).toHaveLength(0);
  });

  it('e-mail code flow: request then verify (Arabic digits accepted)', async () => {
    const m = createMockAuth(); const a = createAuthService(m.client, { redirectTo: 'https://app.example.com' });
    await a.requestEmailCode({ email: E });
    expect(m.calls[0]!.args[0]).toMatchObject({ email: E, options: { shouldCreateUser: true, emailRedirectTo: 'https://app.example.com' } });
    await a.verifyEmailCode({ email: E, token: '١٢٣٤٥٦' });
    expect(m.calls[1]).toEqual({ fn: 'verifyOtp', args: [{ email: E, token: '123456', type: 'email' }] });
  });

  it('expired / wrong code and rate limiting are understandable', async () => {
    const bad = createMockAuth({ verifyOtp: { data: { session: null, user: null }, error: { code: 'otp_expired', message: 'Token has expired or is invalid' } } });
    expect(AppError.is(await createAuthService(bad.client).verifyEmailCode({ email: E, token: '123456' }).catch((e) => e), 'otp_expired')).toBe(true);
    const lim = createMockAuth({ signInWithOtp: { data: {}, error: { code: 'over_email_send_rate_limit', status: 429, message: 'x' } } });
    const err = await createAuthService(lim.client).requestEmailCode({ email: E }).catch((e) => e);
    expect(err.code).toBe('rate_limited'); expect(err.retryable).toBe(true);
  });

  it('sign up: existing e-mail', async () => {
    const m = createMockAuth({ signUp: { data: { session: null, user: null }, error: { code: 'user_already_exists', message: 'x' } } });
    expect(AppError.is(await createAuthService(m.client).signUp({ email: E, password: 'secret12' }).catch((e) => e), 'user_exists')).toBe(true);
  });

  it('offline -> network error', async () => {
    const m = createMockAuth({ signInWithPassword: () => { throw new TypeError('Failed to fetch'); } });
    const err = await createAuthService(m.client).signInWithPassword({ email: E, password: 'secret12' }).catch((e) => e);
    expect(AppError.is(err, 'network')).toBe(true);
    expect(err.messageAr).toMatch(/الإنترنت/);
  });

  it('sign out is blocked while changes are unsynced, unless forced', async () => {
    const m = createMockAuth(); const pending = vi.fn(async () => 3);
    const a = createAuthService(m.client, { pendingCount: pending });
    const err = await a.signOut().catch((e) => e);
    expect(AppError.is(err, 'sign_out_blocked')).toBe(true);
    expect(err.details).toEqual({ pending: 3 });
    expect(m.calls.some((c) => c.fn === 'signOut')).toBe(false);
    await a.signOut({ force: true });
    expect(m.calls.some((c) => c.fn === 'signOut')).toBe(true);
    pending.mockResolvedValue(0);
    await a.signOut();
  });

  it('getSession / getUser / missing session', async () => {
    const m = createMockAuth(); const a = createAuthService(m.client);
    expect((await a.getSession())!.access_token).toBe('a');
    expect((await a.getUser())!.id).toBe('u1');
    const none = createMockAuth({ getUser: { data: { user: null }, error: { name: 'AuthSessionMissingError', message: 'x' } } });
    expect(await createAuthService(none.client).getUser()).toBeNull();
  });

  it('onAuthChange subscribes and unsubscribes', () => {
    const m = createMockAuth(); const off = createAuthService(m.client).onAuthChange(() => {});
    expect(m.subs).toHaveLength(1); off(); expect(m.subs).toHaveLength(0);
  });

  it('ensureSeeded calls seed_defaults; its errors are mapped', async () => {
    const m = createMockAuth(); await createAuthService(m.client).ensureSeeded();
    expect(m.rpcCalls).toEqual(['seed_defaults']);
    const bad = createMockAuth({ rpc: { data: null, error: { message: 'not_authenticated: no user', code: 'P0001' } } });
    expect(AppError.is(await createAuthService(bad.client).ensureSeeded().catch((e) => e), 'not_authenticated')).toBe(true);
  });

  it('password reset + update', async () => {
    const m = createMockAuth(); const a = createAuthService(m.client);
    await a.resetPassword({ email: E }); await a.updatePassword({ password: 'newsecret1' });
    expect(m.calls.map((c) => c.fn)).toEqual(['resetPasswordForEmail', 'updateUser']);
    expect(AppError.is(await a.updatePassword({ password: 'x' }).catch((e) => e), 'validation')).toBe(true);
  });
});

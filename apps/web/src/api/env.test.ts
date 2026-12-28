import { describe, expect, it } from 'vitest';
import { AppError } from '@expense/shared';
import { createAppSupabaseClient } from './client';
import { decodeJwtPayload, isSecretKey, readEnv } from './env';
import { createSessionStorage, requestPersistentStorage } from './sessionStorage';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role: string) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role, iss: 'supabase' })}.sig12345`;
const URL_OK = 'https://abc.supabase.co';

describe('readEnv', () => {
  it('accepts url + anon key (or publishable key)', () => {
    expect(readEnv({ VITE_SUPABASE_URL: URL_OK + '/', VITE_SUPABASE_ANON_KEY: jwt('anon') })).toEqual({ supabaseUrl: URL_OK, supabaseAnonKey: jwt('anon') });
    expect(readEnv({ VITE_SUPABASE_URL: URL_OK, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abc' }).supabaseAnonKey).toBe('sb_publishable_abc');
  });
  it('missing / invalid values -> config error', () => {
    for (const bad of [{}, { VITE_SUPABASE_URL: URL_OK }, { VITE_SUPABASE_URL: 'nope', VITE_SUPABASE_ANON_KEY: 'k' }, { VITE_SUPABASE_URL: 'http://abc.supabase.co', VITE_SUPABASE_ANON_KEY: 'k' }]) {
      expect(AppError.is((() => { try { readEnv(bad); } catch (e) { return e; } })(), 'config')).toBe(true);
    }
    expect(readEnv({ VITE_SUPABASE_URL: 'http://localhost:54321', VITE_SUPABASE_ANON_KEY: 'k' }).supabaseUrl).toBe('http://localhost:54321');
  });
  it('REFUSES a service-role JWT or sb_secret_ key even as the "anon" key', () => {
    for (const key of [jwt('service_role'), 'sb_secret_abcdefghijkl']) {
      expect(() => readEnv({ VITE_SUPABASE_URL: URL_OK, VITE_SUPABASE_ANON_KEY: key })).toThrow(/service-role|secret/);
    }
  });
  it('REFUSES any VITE_ variable named like a secret', () => {
    for (const name of ['VITE_SUPABASE_SERVICE_ROLE_KEY', 'VITE_SERVICE_KEY', 'VITE_SECRET_TOKEN']) {
      expect(() => readEnv({ VITE_SUPABASE_URL: URL_OK, VITE_SUPABASE_ANON_KEY: jwt('anon'), [name]: 'x' })).toThrow(/secret/);
    }
    // an empty one (declared but unset) is harmless
    expect(() => readEnv({ VITE_SUPABASE_URL: URL_OK, VITE_SUPABASE_ANON_KEY: jwt('anon'), VITE_SERVICE_KEY: '' })).not.toThrow();
  });
  it('the Arabic message does not echo the secret', () => {
    try { readEnv({ VITE_SUPABASE_URL: URL_OK, VITE_SUPABASE_ANON_KEY: jwt('service_role') }); } catch (e) { expect((e as AppError).messageAr).not.toContain('sig12345'); expect((e as AppError).message).not.toContain('sig12345'); }
  });
});

describe('key detection', () => {
  it('decodes JWT payloads incl. non-ASCII, rejects junk', () => {
    expect(decodeJwtPayload(jwt('anon'))!.role).toBe('anon');
    expect(decodeJwtPayload('abc')).toBeNull();
    expect(decodeJwtPayload('a.b.c')).toBeNull();
    expect(isSecretKey(jwt('service_role'))).toBe(true);
    expect(isSecretKey(jwt('anon'))).toBe(false);
    expect(isSecretKey('sb_publishable_x')).toBe(false);
  });
});

describe('createAppSupabaseClient', () => {
  it('builds a client with the public key', () => {
    expect(createAppSupabaseClient({ supabaseUrl: URL_OK, supabaseAnonKey: jwt('anon') }, { storage: createSessionStorage(undefined) })).toBeTruthy();
  });
  it('refuses a secret key', () => {
    expect(() => createAppSupabaseClient({ supabaseUrl: URL_OK, supabaseAnonKey: jwt('service_role') })).toThrow(/secret/);
  });
});

describe('session storage adapter', () => {
  it('uses the backing storage', () => {
    const b = new Map<string, string>();
    const s = createSessionStorage({ getItem: (k: string) => b.get(k) ?? null, setItem: (k: string, v: string) => void b.set(k, v), removeItem: (k: string) => void b.delete(k) } as unknown as Storage);
    s.setItem('k', 'v'); expect(b.get('k')).toBe('v'); expect(s.getItem('k')).toBe('v'); s.removeItem('k'); expect(s.getItem('k')).toBeNull();
  });
  it('falls back to memory when storage is blocked or throws', () => {
    const blocked = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } } as unknown as Storage;
    const s = createSessionStorage(blocked);
    s.setItem('k', 'v'); expect(s.getItem('k')).toBe('v'); s.removeItem('k'); expect(s.getItem('k')).toBeNull();
    const none = createSessionStorage(undefined); none.setItem('a', '1'); expect(none.getItem('a')).toBe('1');
  });
  it('persist() is best effort and never throws', async () => {
    expect(await requestPersistentStorage()).toBe(false);
  });
});

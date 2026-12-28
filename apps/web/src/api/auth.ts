import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js';
import {
  AppError, mapAuthError, mapPostgrestError, requestCodeSchema, signInPasswordSchema, signUpSchema,
  toAppError, updatePasswordSchema, verifyCodeSchema, email as emailSchema,
} from '@expense/shared';
import type { AppSupabaseClient } from './client';

export interface AuthServiceOptions {
  /** number of local changes not yet synced; sign-out is refused while > 0 unless forced */
  pendingCount?: () => number | Promise<number>;
  /** where the e-mail links return to (password reset / magic link) */
  redirectTo?: string;
  /**
   * the session saved on this device. Used ONLY when the network is unreachable (offline start): the app then opens on the
   * cached data and queued writes instead of the sign-in screen. Nothing is trusted for server calls: they still need a real token.
   */
  offlineSession?: () => Session | null;
}

/** reads supabase-js's persisted session straight from storage (no network) */
export function readStoredSession(storage: { getItem(k: string): string | null }, key = 'expense-tracker.auth'): Session | null {
  try {
    const raw = storage.getItem(key); if (!raw) return null;
    const s = JSON.parse(raw) as Partial<Session> | null;
    return s && typeof s.access_token === 'string' && s.user && typeof s.user.id === 'string' ? (s as Session) : null;
  } catch { return null; }
}

export function createAuthService(client: AppSupabaseClient, opts: AuthServiceOptions = {}) {
  const fail = (error: unknown): never => { throw mapAuthError(error as never); };
  const parse = <T>(schema: { parse(v: unknown): T }, v: unknown): T => {
    try { return schema.parse(v); } catch (e) { throw toAppError(e); }
  };

  const service = {
    async signUp(input: { email: string; password: string }): Promise<{ session: Session | null; user: User | null }> {
      const v = parse(signUpSchema, input);
      const { data, error } = await client.auth.signUp({ email: v.email, password: v.password, options: { emailRedirectTo: opts.redirectTo } });
      if (error) fail(error);
      return { session: data.session, user: data.user };
    },

    async signInWithPassword(input: { email: string; password: string }): Promise<Session> {
      const v = parse(signInPasswordSchema, input);
      const { data, error } = await client.auth.signInWithPassword(v);
      if (error || !data.session) return fail(error ?? { code: 'unknown' });
      return data.session;
    },

    /** step 1 of the e-mail code flow: sends a 6-digit code (also a magic link by default) */
    async requestEmailCode(input: { email: string }): Promise<void> {
      const v = parse(requestCodeSchema, input);
      const { error } = await client.auth.signInWithOtp({ email: v.email, options: { shouldCreateUser: true, emailRedirectTo: opts.redirectTo } });
      if (error) fail(error);
    },

    /** step 2: verify the code typed by the user */
    async verifyEmailCode(input: { email: string; token: string }): Promise<Session> {
      const v = parse(verifyCodeSchema, input);
      const { data, error } = await client.auth.verifyOtp({ email: v.email, token: v.token, type: 'email' });
      if (error || !data.session) return fail(error ?? { code: 'otp_expired' });
      return data.session;
    },

    async resetPassword(input: { email: string }): Promise<void> {
      const v = parse(requestCodeSchema, input);
      const { error } = await client.auth.resetPasswordForEmail(v.email, { redirectTo: opts.redirectTo });
      if (error) fail(error);
    },

    async updatePassword(input: { password: string }): Promise<void> {
      const v = parse(updatePasswordSchema, input);
      const { error } = await client.auth.updateUser({ password: v.password });
      if (error) fail(error);
    },

    /** refuses while unsynced changes exist (they would be lost with the local cache) */
    async signOut(o: { force?: boolean } = {}): Promise<void> {
      if (!o.force && opts.pendingCount) {
        const n = await opts.pendingCount();
        if (n > 0) throw new AppError('sign_out_blocked', { details: { pending: n } });
      }
      const { error } = await client.auth.signOut();
      if (error) fail(error);
    },

    async getSession(): Promise<Session | null> {
      const { data, error } = await client.auth.getSession();
      if (error) {
        const offline = mapAuthError(error as never).retryable ? opts.offlineSession?.() ?? null : null;
        if (offline) return offline;
        fail(error);
      }
      return data.session;
    },

    async getUser(): Promise<User | null> {
      const { data, error } = await client.auth.getUser();
      if (error) {
        if (error.name === 'AuthSessionMissingError') return null;
        fail(error);
      }
      return data.user;
    },

    onAuthChange(cb: (event: AuthChangeEvent, session: Session | null) => void): () => void {
      const { data } = client.auth.onAuthStateChange(cb);
      return () => data.subscription.unsubscribe();
    },

    /** creates the default accounts/categories once after the first sign-in (idempotent on the server) */
    async ensureSeeded(): Promise<void> {
      const { error } = await client.rpc('seed_defaults');
      if (error) throw mapPostgrestError(error);
    },

    isValidEmail: (s: string): boolean => emailSchema.safeParse(s).success,
  };

  // a thrown fetch error (offline) must also come out as an AppError
  const SYNC = new Set(['onAuthChange', 'isValidEmail']);
  for (const [k, fn] of Object.entries(service)) {
    if (SYNC.has(k)) continue;
    (service as Record<string, unknown>)[k] = async (...a: unknown[]) => {
      try { return await (fn as (...x: unknown[]) => Promise<unknown>)(...a); }
      catch (e) { throw e instanceof AppError ? e : mapAuthError(e as never); }
    };
  }
  return service;
}
export type AuthService = ReturnType<typeof createAuthService>;

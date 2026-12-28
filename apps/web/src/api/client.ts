import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppError } from '@expense/shared';
import { isSecretKey, type PublicEnv } from './env';
import { createSessionStorage, type SessionStorageLike } from './sessionStorage';

export type AppSupabaseClient = SupabaseClient;

export interface ClientOptions {
  storage?: SessionStorageLike;
  storageKey?: string;
}

/**
 * The only place that builds the Supabase client. Long-lived phone session =
 * persistSession + autoRefreshToken (refresh-token lifetime is set in the Supabase dashboard).
 */
export function createAppSupabaseClient(env: PublicEnv, opts: ClientOptions = {}): AppSupabaseClient {
  if (isSecretKey(env.supabaseAnonKey)) {
    throw new AppError('config', { message: 'refusing to build a browser client with a secret key' });
  }
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
      storage: opts.storage ?? createSessionStorage(),
      storageKey: opts.storageKey ?? 'expense-tracker.auth',
    },
    global: { headers: { 'x-client-info': 'expense-tracker-web' } },
  });
}

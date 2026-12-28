import { AppError } from '@expense/shared';

// =============================================================================
// Reads the public configuration and REFUSES anything that looks like a secret.
// Only the project URL and the anon/publishable key may reach the browser.
// The service-role key belongs to GitHub Actions secrets (backup job) only.
// =============================================================================
export interface PublicEnv {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

const FORBIDDEN_NAME = /(service|secret|private)/i;

/** decode the payload of a JWT without verifying it (browser + node) */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1].length / 4) * 4, '=');
    const json = decodeURIComponent(
      atob(b64).split('').map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
    );
    const v: unknown = JSON.parse(json);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** true when the key grants admin power (must never be shipped to a browser) */
export function isSecretKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  const payload = decodeJwtPayload(key);
  return payload?.role === 'service_role';
}

export function readEnv(source: Record<string, string | boolean | undefined>): PublicEnv {
  for (const [name, value] of Object.entries(source)) {
    if (name.startsWith('VITE_') && FORBIDDEN_NAME.test(name) && value) {
      throw new AppError('config', {
        message: `${name} looks like a secret and must not be exposed to the browser`,
        messageAr: 'فيه مفتاح سري متعرّف بشكل غلط في إعدادات الواجهة. شيله فورًا.',
      });
    }
  }
  const url = String(source.VITE_SUPABASE_URL ?? '').trim();
  const key = String(source.VITE_SUPABASE_ANON_KEY ?? source.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  if (!url || !key) throw new AppError('config', { message: 'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY missing' });
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new AppError('config', { message: 'VITE_SUPABASE_URL is not a valid URL' }); }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !local) throw new AppError('config', { message: 'VITE_SUPABASE_URL must use https' });
  if (isSecretKey(key)) {
    throw new AppError('config', {
      message: 'the configured key is a service-role/secret key',
      messageAr: 'المفتاح المستخدم مفتاح سري (service role) ومينفعش يتحط في التطبيق.',
    });
  }
  return { supabaseUrl: parsed.origin, supabaseAnonKey: key };
}

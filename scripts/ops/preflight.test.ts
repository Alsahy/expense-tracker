import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs without types
import { preflight } from './preflight.mjs';

const jwt = (p: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(p)).toString('base64url')}.sig`;
const good = { TARGET_ENV: 'prod', VITE_APP_ENV: 'prod', VITE_SUPABASE_URL: 'https://prodref.supabase.co', SUPABASE_PROJECT_REF: 'prodref', DEV_PROJECT_REF: 'devref', PROD_PROJECT_REF: 'prodref', VITE_SUPABASE_ANON_KEY: jwt({ role: 'anon', ref: 'prodref' }), VITE_SENTRY_DSN: 'https://k@o1.ingest.sentry.io/2' };
const run = (o: Record<string, string | undefined>) => preflight({ ...good, ...o }) as { errors: string[]; warnings: string[] };

describe('deploy preflight', () => {
  it('a correct prod config passes with no warnings', () => { expect(run({})).toEqual({ errors: [], warnings: [] }); });
  it('a correct dev config passes', () => { expect(run({ TARGET_ENV: 'dev', VITE_APP_ENV: 'dev', VITE_SUPABASE_URL: 'https://devref.supabase.co', SUPABASE_PROJECT_REF: 'devref', VITE_SUPABASE_ANON_KEY: 'sb_publishable_abc' }).errors).toEqual([]); });
  it('refuses a service-role JWT or a sb_secret_ key as the browser key', () => {
    expect(run({ VITE_SUPABASE_ANON_KEY: jwt({ role: 'service_role' }) }).errors.join()).toMatch(/role "service_role"/);
    expect(run({ VITE_SUPABASE_ANON_KEY: 'sb_secret_xxx' }).errors.join()).toMatch(/SECRET key/);
  });
  it('refuses prod built against the dev database (and the reverse), or migrations to a different project than the app uses', () => {
    expect(run({ VITE_SUPABASE_URL: 'https://devref.supabase.co' }).errors.join()).toMatch(/must be the same project/);
    expect(run({ SUPABASE_PROJECT_REF: 'devref', VITE_SUPABASE_URL: 'https://devref.supabase.co', VITE_SUPABASE_ANON_KEY: jwt({ role: 'anon', ref: 'devref' }) }).errors.join()).toMatch(/target is prod but the project is the DEV project/);
    expect(run({ TARGET_ENV: 'dev', VITE_APP_ENV: 'dev' }).errors.join()).toMatch(/target is dev but the project is the PROD project/);
  });
  it('refuses an anon key that belongs to another project', () => { expect(run({ VITE_SUPABASE_ANON_KEY: jwt({ role: 'anon', ref: 'devref' }) }).errors.join()).toMatch(/belongs to project "devref"/); });
  it('dev and prod must be different projects', () => { expect(run({ DEV_PROJECT_REF: 'prodref' }).errors.join()).toMatch(/separate Supabase projects/); });
  it('banner variable must match the target', () => { expect(run({ VITE_APP_ENV: 'dev' }).errors.join()).toMatch(/VITE_APP_ENV/); });
  it('https only; missing values are errors; no secret-looking VITE_ names', () => {
    expect(run({ VITE_SUPABASE_URL: 'http://prodref.supabase.co' }).errors.join()).toMatch(/https/);
    expect(run({ VITE_SUPABASE_ANON_KEY: '' }).errors.join()).toMatch(/missing/);
    expect(run({ TARGET_ENV: 'staging' }).errors.join()).toMatch(/TARGET_ENV/);
    expect(run({ VITE_SERVICE_KEY: 'x' }).errors.join()).toMatch(/looks like a secret/);
  });
  it('no Sentry DSN is only a warning', () => { const r = run({ VITE_SENTRY_DSN: '' }); expect(r.errors).toEqual([]); expect(r.warnings.join()).toMatch(/SENTRY/); });
});

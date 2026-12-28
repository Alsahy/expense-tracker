// Pre-deploy guard: stops a deployment that would point the wrong build at the wrong database, or ship a secret.
// Pure function (tested) + a tiny CLI:  TARGET_ENV=prod VITE_SUPABASE_URL=... node scripts/ops/preflight.mjs
import { pathToFileURL } from 'node:url';

const payloadOf = (jwt) => { try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8')); } catch { return null; } };

/** @param {Record<string,string|undefined>} env  @returns {{errors:string[], warnings:string[]}} */
export function preflight(env) {
  const errors = [], warnings = [];
  const target = env.TARGET_ENV;
  if (target !== 'dev' && target !== 'prod') errors.push(`TARGET_ENV must be "dev" or "prod" (got "${target ?? ''}")`);
  if (env.VITE_APP_ENV !== target) errors.push(`VITE_APP_ENV ("${env.VITE_APP_ENV ?? ''}") must equal TARGET_ENV ("${target ?? ''}"): it drives the non-production banner`);

  let host = '';
  try { const u = new URL(env.VITE_SUPABASE_URL ?? ''); host = u.host; if (u.protocol !== 'https:') errors.push('VITE_SUPABASE_URL must be https'); } catch { errors.push('VITE_SUPABASE_URL is missing or not a URL'); }
  const ref = env.SUPABASE_PROJECT_REF;
  if (!ref) errors.push('SUPABASE_PROJECT_REF is missing (the project the MIGRATIONS will be applied to)');
  else if (host && host !== `${ref}.supabase.co`) errors.push(`the app would talk to "${host}" but migrations go to project "${ref}": they must be the same project`);

  const devRef = env.DEV_PROJECT_REF, prodRef = env.PROD_PROJECT_REF;
  if (devRef && prodRef && devRef === prodRef) errors.push('DEV_PROJECT_REF and PROD_PROJECT_REF are the same: dev and prod must be separate Supabase projects');
  if (ref && target === 'prod' && devRef && ref === devRef) errors.push('target is prod but the project is the DEV project');
  if (ref && target === 'dev' && prodRef && ref === prodRef) errors.push('target is dev but the project is the PROD project');

  const key = env.VITE_SUPABASE_ANON_KEY ?? '';
  if (!key) errors.push('VITE_SUPABASE_ANON_KEY is missing');
  else if (key.startsWith('sb_secret_')) errors.push('VITE_SUPABASE_ANON_KEY is a SECRET key: it would be published inside the app');
  else if (!key.startsWith('sb_publishable_')) {
    const p = payloadOf(key);
    if (!p) errors.push('VITE_SUPABASE_ANON_KEY is neither a publishable key nor a JWT');
    else if (p.role !== 'anon') errors.push(`VITE_SUPABASE_ANON_KEY has role "${p.role}", expected "anon": it would give admin power to every visitor`);
    else if (ref && p.ref && p.ref !== ref) errors.push(`the anon key belongs to project "${p.ref}" but the target project is "${ref}"`);
  }
  for (const name of Object.keys(env)) if (name.startsWith('VITE_') && /(service|secret|private|password|token)/i.test(name) && !/^VITE_SENTRY_DSN$/.test(name) && env[name]) errors.push(`${name}: a VITE_ variable is public by construction, its name looks like a secret`);

  if (env.VITE_SENTRY_DSN) { try { if (new URL(env.VITE_SENTRY_DSN).protocol !== 'https:') errors.push('VITE_SENTRY_DSN must be https'); } catch { errors.push('VITE_SENTRY_DSN is not a URL'); } }
  else warnings.push('VITE_SENTRY_DSN is empty: errors will NOT be reported');
  return { errors, warnings };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { errors, warnings } = preflight(process.env);
  for (const w of warnings) console.log(`::warning::${w}`);
  for (const e of errors) console.log(`::error::${e}`);
  if (errors.length) { console.error(`preflight FAILED (${errors.length})`); process.exit(1); }
  console.log(`preflight ok (${process.env.TARGET_ENV})`);
}

// Builds the web app for the e2e suite: pointed at the local e2e API (scripts/e2e/server.ts) with a throw-away anon-role key.
import { spawnSync } from 'node:child_process';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const env = { ...process.env, VITE_SUPABASE_URL: 'http://127.0.0.1:54399', VITE_SUPABASE_ANON_KEY: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ role: 'anon', iss: 'e2e' })}.sig` };
const r = spawnSync('npm', ['run', 'build', '-w', 'apps/web'], { stdio: 'inherit', env, shell: process.platform === 'win32' });
process.exit(r.status ?? 1);

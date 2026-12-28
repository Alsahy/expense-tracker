// E2E backend: a small Supabase-compatible HTTP server (GoTrue + PostgREST subset) over the REAL migrations on PGlite,
// plus a static server for the BUILT web app. The browser talks to it exactly as it would to Supabase (supabase-js over HTTP),
// so sign-in, RLS (the request's JWT decides the role), RPCs and error mapping are all the real thing.
//   tsx scripts/e2e/server.ts      API :54399   app :4173 (apps/web/dist)
// Test-only control endpoints live under /__e2e (reset, sql). Never ship this: it accepts any unsigned token.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPgliteDb } from '../../apps/web/src/api/testing/pgliteDb';

const API_PORT = Number(process.env.E2E_API_PORT ?? 54399), APP_PORT = Number(process.env.E2E_APP_PORT ?? 4173);
const DIST = join(process.cwd(), 'apps/web/dist');
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload: Record<string, unknown>) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.e2e-signature`;
const claims = (token: string): { sub?: string; role?: string } | null => { try { return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')); } catch { return null; } };

let db: Awaited<ReturnType<typeof createPgliteDb>>;
const users = new Map<string, { id: string; email: string; password: string }>();
const refresh = new Map<string, string>();       // refresh token -> user id
let chain: Promise<unknown> = Promise.resolve();
/** PGlite has ONE connection: requests run one at a time */
const serial = <T,>(fn: () => Promise<T>): Promise<T> => { const r = chain.then(fn, fn); chain = r.catch(() => undefined); return r; };

async function boot() { db = await createPgliteDb({ wireFormat: true }); users.clear(); refresh.clear(); }

const session = (u: { id: string; email: string }) => {
  const now = Math.floor(Date.now() / 1000), exp = now + 3600;
  const rt = randomUUID(); refresh.set(rt, u.id);
  return { access_token: jwt({ sub: u.id, role: 'authenticated', email: u.email, aud: 'authenticated', exp, iat: now }), token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: rt, user: userObj(u) };
};
const userObj = (u: { id: string; email: string }) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: new Date().toISOString(), phone: '', app_metadata: { provider: 'email' }, user_metadata: {}, identities: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() });

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,apikey,content-type,x-client-info,prefer,accept,range,accept-profile,content-profile,x-supabase-api-version', 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range' };
function send(res: ServerResponse, status: number, body?: unknown, extra: Record<string, string> = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { ...CORS, 'content-type': 'application/json', ...extra }); res.end(text);
}
const readBody = (req: IncomingMessage) => new Promise<string>((ok) => { const c: Buffer[] = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c).toString('utf8'))); });

// ------------------------------------------------------------------ GoTrue
async function auth(req: IncomingMessage, res: ServerResponse, url: URL, body: Record<string, unknown>) {
  const path = url.pathname.replace('/auth/v1', '');
  const bad = (code: number, error: string, msg: string, errorCode?: string) => send(res, code, { code, error, error_code: errorCode, msg, error_description: msg, message: msg });
  if (path === '/signup' && req.method === 'POST') {
    const email = String(body.email ?? '').toLowerCase(), password = String(body.password ?? '');
    if (users.has(email)) return bad(422, 'user_already_exists', 'User already registered', 'user_already_exists');
    if (password.length < 6) return bad(422, 'weak_password', 'Password should be at least 6 characters.', 'weak_password');
    const id = await serial(() => db.newUser(email)); users.set(email, { id, email, password });
    return send(res, 200, session({ id, email }));
  }
  if (path === '/token' && req.method === 'POST') {
    const grant = url.searchParams.get('grant_type');
    if (grant === 'password') {
      const u = users.get(String(body.email ?? '').toLowerCase());
      if (!u || u.password !== body.password) return bad(400, 'invalid_grant', 'Invalid login credentials', 'invalid_credentials');
      return send(res, 200, session(u));
    }
    if (grant === 'refresh_token') {
      const id = refresh.get(String(body.refresh_token)); const u = [...users.values()].find((x) => x.id === id);
      if (!u) return bad(400, 'invalid_grant', 'Invalid Refresh Token: Refresh Token Not Found', 'refresh_token_not_found');
      return send(res, 200, session(u));
    }
  }
  if (path === '/user') {
    const t = (req.headers.authorization ?? '').replace(/^Bearer /, ''); const c = claims(t); const u = [...users.values()].find((x) => x.id === c?.sub);
    if (!u) return bad(401, 'unauthorized', 'invalid JWT', 'bad_jwt');
    return send(res, 200, userObj(u));
  }
  if (path === '/logout') return send(res, 204);
  if (path === '/otp' || path === '/recover') return send(res, 200, {});
  return bad(404, 'not_found', `unsupported auth endpoint ${req.method} ${path}`);
}

// ------------------------------------------------------------------ PostgREST subset
const STATUS: Record<string, number> = { '42501': 403, '23505': 409, PGRST116: 406, PGRST202: 404 };
function sendError(res: ServerResponse, e: { code?: string; message?: string; details?: string; hint?: string }) {
  send(res, STATUS[e.code ?? ''] ?? 400, { code: e.code ?? 'P0001', message: e.message ?? 'error', details: e.details ?? null, hint: e.hint ?? null });
}
const decode = (v: string) => decodeURIComponent(v);
const lit = (v: string): unknown => v;

async function rest(req: IncomingMessage, res: ServerResponse, url: URL, raw: string) {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const c = claims(token);
  const name = url.pathname.replace('/rest/v1/', '');
  const body = raw ? JSON.parse(raw) : null;
  return serial(async () => {
    if (!c?.sub || c.role !== 'authenticated') {                      // anon key only: the real thing answers 401/403 for everything in `public`
      return sendError(res, { code: '42501', message: 'permission denied (no authenticated session)' });
    }
    await db.loginAs(c.sub);
    if (name.startsWith('rpc/')) {
      const r = await db.db.rpc(name.slice(4), body ?? {}) as { data: unknown; error: { code?: string; message?: string } | null };
      return r.error ? sendError(res, r.error) : send(res, 200, r.data ?? null);
    }
    const q = db.db.from(name) as unknown as Record<string, (...a: unknown[]) => unknown> & PromiseLike<{ data: unknown; error: { code?: string } | null }>;
    const method = req.method!, p = url.searchParams;
    const wantOne = /vnd\.pgrst\.object/.test(String(req.headers.accept ?? ''));
    const returning = /return=representation/.test(String(req.headers.prefer ?? ''));
    let cur: typeof q = q;
    const cols = p.get('select');
    if (method === 'POST') { if (Array.isArray(body)) return sendError(res, { code: 'E2E501', message: 'bulk insert not supported by the e2e server' }); cur = (cur.insert(body) as typeof q); if (cols) cur = cur.select(cols) as typeof q; }
    else if (method === 'PATCH') { cur = cur.update(body) as typeof q; if (cols) cur = cur.select(cols) as typeof q; }
    else if (method === 'GET') cur = cur.select(cols ?? '*') as typeof q;
    else return sendError(res, { code: 'E2E501', message: `unsupported method ${method}` });

    for (const [k, v] of p.entries()) {
      if (['select', 'order', 'limit', 'offset', 'columns', 'on_conflict'].includes(k)) continue;
      if (k === 'or') { cur = cur.or(v.replace(/^\(|\)$/g, '')) as typeof q; continue; }
      const m = /^(not\.)?([a-z]+)\.(.*)$/.exec(v); if (!m) return sendError(res, { code: 'E2E501', message: `bad filter ${k}=${v}` });
      const [, neg, op, val] = m;
      if (neg && op === 'is' && val === 'null') cur = cur.not(k, 'is', null) as typeof q;
      else if (neg) return sendError(res, { code: 'E2E501', message: `unsupported filter ${k}=${v}` });
      else if (op === 'eq') cur = cur.eq(k, lit(val!)) as typeof q;
      else if (op === 'is') cur = cur.is(k, val === 'null' ? null : val === 'true') as typeof q;
      else if (op === 'gte') cur = cur.gte(k, lit(val!)) as typeof q;
      else if (op === 'lte') cur = cur.lte(k, lit(val!)) as typeof q;
      else if (op === 'ilike') cur = cur.ilike(k, val!) as typeof q;
      else return sendError(res, { code: 'E2E501', message: `unsupported operator ${op} (${k}=${v}) - extend scripts/e2e/server.ts` });
    }
    for (const o of (p.get('order') ?? '').split(',').filter(Boolean)) { const [col, dir] = o.split('.'); cur = cur.order(col, { ascending: dir !== 'desc' }) as typeof q; }
    if (p.get('limit') || p.get('offset')) { const off = Number(p.get('offset') ?? 0), lim = Number(p.get('limit') ?? 1000); cur = cur.range(off, off + lim - 1) as typeof q; }
    if (wantOne) cur = cur.single() as typeof q;
    const r = await cur;
    if (r.error) return sendError(res, r.error);
    if (method !== 'GET' && !returning) return send(res, 201);
    return send(res, 200, r.data);
  });
}

// ------------------------------------------------------------------ servers
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
function serveApp(req: IncomingMessage, res: ServerResponse) {
  const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
  let file = normalize(join(DIST, path));
  if (!file.startsWith(DIST)) { res.writeHead(403); return res.end(); }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');          // SPA fallback
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'service-worker-allowed': '/' });
  res.end(readFileSync(file));
}

await boot();
createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    const url = new URL(req.url!, `http://127.0.0.1:${API_PORT}`);
    const raw = await readBody(req);
    if (url.pathname === '/__e2e/health') return send(res, 200, { ok: true });
    if (url.pathname === '/__e2e/reset') { await serial(async () => { await db.pg.close(); await boot(); }); return send(res, 200, { ok: true }); }
    if (url.pathname === '/__e2e/sql') {                         // superuser SQL for assertions / data setup: { sql, params }
      const { sql, params } = JSON.parse(raw) as { sql: string; params?: unknown[] };
      return serial(async () => { await db.pg.exec('reset role'); try { const r = await db.pg.query(sql, params ?? []); return send(res, 200, { rows: r.rows, affected: r.affectedRows ?? 0 }); } catch (e) { return send(res, 400, { error: String(e) }); } });
    }
    if (url.pathname.startsWith('/auth/v1/')) return await auth(req, res, url, raw ? JSON.parse(raw) : {});
    if (url.pathname.startsWith('/rest/v1/')) return await rest(req, res, url, raw);
    send(res, 404, { message: 'not found' });
  } catch (e) { send(res, 500, { message: String(e) }); }
}).listen(API_PORT, '127.0.0.1', () => console.log(`[e2e] API  http://127.0.0.1:${API_PORT}`));
createServer(serveApp).listen(APP_PORT, '127.0.0.1', () => console.log(`[e2e] APP  http://127.0.0.1:${APP_PORT}  (dist)`));

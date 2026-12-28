// Runs the REAL migrations on PGlite and exposes an `rpc()` that behaves like PostgREST:
// setof/table functions -> array, single composite/jsonb/scalar -> one value.
// Used by the integration test to prove that what the repositories SEND is accepted by the SQL.
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../repositories/base';

const SUPABASE = join(process.cwd(), 'supabase');

/** `wireFormat`: return `date` columns as 'YYYY-MM-DD' strings, like PostgREST does over HTTP (used by the e2e server) */
export async function createPgliteDb(opts: { wireFormat?: boolean } = {}) {
  const pg = new PGlite(opts.wireFormat ? { parsers: { 1082: (v: string) => v } } : undefined);
  await pg.exec(readFileSync(join(SUPABASE, 'tests/stub/supabase_stub.sql'), 'utf8'));
  for (const f of readdirSync(join(SUPABASE, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    await pg.exec(readFileSync(join(SUPABASE, 'migrations', f), 'utf8'));
  }

  const meta = new Map<string, { retset: boolean; args: string[] }>();
  const { rows } = await pg.query<{ proname: string; proretset: boolean; args: string[] | null }>(
    `select p.proname, p.proretset, p.proargnames as args from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`);
  for (const r of rows) meta.set(r.proname, { retset: r.proretset, args: r.args ?? [] });

  async function newUser(email: string): Promise<string> {
    await pg.exec('reset role');
    const r = await pg.query<{ id: string }>(`insert into auth.users (email) values ($1) returning id`, [email]);
    return r.rows[0]!.id;
  }
  async function loginAs(uid: string) {
    await pg.exec('reset role');
    await pg.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)`,
      [uid, JSON.stringify({ sub: uid, role: 'authenticated' })]);
    await pg.exec('set role authenticated');
  }
  const asSuper = async <T>(fn: () => Promise<T>): Promise<T> => {
    await pg.exec('reset role');
    try { return await fn(); } finally { await pg.exec('set role authenticated'); }
  };

  const toPgError = (e: unknown) => {
    const x = e as { message?: string; code?: string; detail?: string; hint?: string };
    return { message: x.message ?? String(e), code: x.code, details: x.detail, hint: x.hint };
  };

  const db = {
    async rpc(name: string, args: Record<string, unknown> = {}) {
      const m = meta.get(name);
      if (!m) return { data: null, error: { message: `unknown function ${name}`, code: 'PGRST202' } };
      const keys = Object.keys(args);
      const bad = keys.filter((k) => !m.args.includes(k));
      if (bad.length) return { data: null, error: { message: `unknown parameter(s) ${bad.join(',')} for ${name}`, code: 'PGRST202' } };
      const params = keys.map((k) => {
        const v = args[k];
        // PostgREST turns a JSON array of scalars into a Postgres array (uuid[] ...); arrays of objects stay jsonb
        if (Array.isArray(v) && v.every((x) => typeof x === 'string' || typeof x === 'number')) return `{${v.map((x) => `"${String(x).replace(/(["\\])/g, '\\$1')}"`).join(',')}}`;
        return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
      });
      const call = `${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`;
      try {
        const res = await pg.query<Record<string, unknown>>(`select * from public.${call}`, params);
        if (m.retset) return { data: res.rows, error: null };
        const row = res.rows[0];
        if (row && res.fields.length === 1 && res.fields[0]!.name === name) return { data: row[name] ?? null, error: null };
        return { data: row ?? null, error: null };
      } catch (e) { return { data: null, error: toPgError(e) }; }
    },
    from: (table: string) => fromTable(table),
  };

  /** the small subset of the PostgREST query builder that the repositories use, translated to SQL (RLS applies: role = authenticated) */
  function fromTable(table: string) {
    const ident = (n: string) => { if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Error(`bad identifier ${n}`); return `"${n}"`; };
    let op: 'select' | 'insert' | 'update' = 'select';
    let cols = '*'; let row: Record<string, unknown> = {};
    const where: string[] = []; const params: unknown[] = []; const order: string[] = [];
    let limit: number | null = null; let offset = 0; let mode: 'many' | 'single' | 'maybe' = 'many';
    const p = (v: unknown) => `$${params.push(v !== null && typeof v === 'object' ? JSON.stringify(v) : v)}`;
    const colList = (c: string) => (c === '*' ? '*' : c.split(',').map((x) => ident(x.trim())).join(', '));

    async function run() {
      let sql: string;
      if (op === 'insert') {
        const k = Object.keys(row);
        sql = `insert into public.${ident(table)} (${k.map(ident).join(', ')}) values (${k.map((x) => p(row[x])).join(', ')}) returning ${colList(cols)}`;
      } else if (op === 'update') {
        const sets = Object.keys(row).map((x) => `${ident(x)} = ${p(row[x])}`).join(', ');
        sql = `update public.${ident(table)} set ${sets}${where.length ? ` where ${where.join(' and ')}` : ''} returning ${colList(cols)}`;
      } else {
        sql = `select ${colList(cols)} from public.${ident(table)}${where.length ? ` where ${where.join(' and ')}` : ''}${order.length ? ` order by ${order.join(', ')}` : ''}${limit !== null ? ` limit ${limit}` : ''}${offset ? ` offset ${offset}` : ''}`;
      }
      try {
        const rows = (await pg.query<Record<string, unknown>>(sql, params)).rows;
        if (mode === 'many') return { data: rows, error: null };
        if (mode === 'maybe') return { data: rows[0] ?? null, error: null };
        if (rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
        return { data: rows[0], error: null };
      } catch (e) { return { data: null, error: toPgError(e) }; }
    }

    const q: Record<string, unknown> = {
      select(c = '*') { cols = c; return q; },
      insert(r: Record<string, unknown>) { op = 'insert'; row = r; cols = 'id'; return q; },
      update(r: Record<string, unknown>) { op = 'update'; row = r; cols = 'id'; return q; },
      eq(c: string, v: unknown) { where.push(`${ident(c)} = ${p(v)}`); return q; },
      is(c: string, v: null | boolean) { where.push(`${ident(c)} is ${v === null ? 'null' : v}`); return q; },
      not(c: string, o: string, v: unknown) { if (o !== 'is' || v !== null) throw new Error('only .not(col, "is", null) is supported'); where.push(`${ident(c)} is not null`); return q; },
      gte(c: string, v: unknown) { where.push(`${ident(c)} >= ${p(v)}`); return q; },
      lte(c: string, v: unknown) { where.push(`${ident(c)} <= ${p(v)}`); return q; },
      ilike(c: string, v: string) { where.push(`${ident(c)} ilike ${p(v)}`); return q; },
      or(expr: string) {
        const parts = expr.split(',').map((x) => { const m = /^([a-z_]+)\.eq\.(.+)$/.exec(x); if (!m) throw new Error(`unsupported or() part ${x}`); return `${ident(m[1]!)} = ${p(m[2])}`; });
        where.push(`(${parts.join(' or ')})`); return q;
      },
      order(c: string, o: { ascending?: boolean } = {}) { order.push(`${ident(c)} ${o.ascending === false ? 'desc' : 'asc'}`); return q; },
      limit(n: number) { limit = n; return q; },
      range(a: number, b: number) { offset = a; limit = b - a + 1; return q; },
      single() { mode = 'single'; return q; },
      maybeSingle() { mode = 'maybe'; return q; },
      then(ok: (r: unknown) => unknown, bad?: (e: unknown) => unknown) { return run().then(ok, bad); },
    };
    return q;
  }

  return { pg, db: db as unknown as Db, newUser, loginAs, asSuper };
}

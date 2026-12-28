import type { PGlite } from '@electric-sql/pglite';
import type { Row } from '../format';
import { orderFor } from '../tables';
import type { DataSource } from '../source';

const CAST: Record<string, string> = { p_user: 'uuid', p_stage: 'uuid', p_table: 'text', p_rows: 'jsonb', p_expected: 'jsonb', p_source: 'jsonb', p_mode: 'text', p_safety: 'uuid', p_meta: 'uuid' };
const q = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** DataSource over PGlite acting as the service role (bypasses RLS like the real service key). Test double only. */
export function pgliteSource(db: PGlite): DataSource {
  const svc = () => db.exec(`select set_config('request.jwt.claims', '{"role":"service_role"}', false), set_config('request.jwt.claim.sub', '', false)`);
  const where = (m: Row) => { const k = Object.keys(m); return { sql: k.length ? ' where ' + k.map((c, i) => `${q(c)} = $${i + 1}`).join(' and ') : '', params: k.map((c) => m[c]) }; };
  return {
    async fetchAll(t) { await svc(); return (await db.query<Row>(`select to_jsonb(x) as j from public.${q(t)} x order by ${orderFor(t).map((c) => `x.${q(c)}`).join(', ')}`)).rows.map((r) => (r as unknown as { j: Row }).j); },
    async select(t, m = {}) { await svc(); const w = where(m); return (await db.query<{ j: Row }>(`select to_jsonb(x) as j from public.${q(t)} x${w.sql}`, w.params)).rows.map((r) => r.j); },
    async insert(t, row) { await svc(); const r = await db.query<{ j: Row }>(`insert into public.${q(t)} (${Object.keys(row).map(q).join(', ')}) select ${Object.keys(row).map(q).join(', ')} from jsonb_populate_record(null::public.${q(t)}, $1::jsonb) returning to_jsonb(${q(t)}) as j`, [JSON.stringify(row)]); return r.rows[0]!.j; },
    async update(t, m, patch) { await svc(); const pk = Object.keys(patch); const w = where(m); const off = pk.length;
      const sets = pk.map((c, i) => `${q(c)} = (jsonb_populate_record(null::public.${q(t)}, $${i + 1}::jsonb)).${q(c)}`).join(', ');
      await db.query(`update public.${q(t)} set ${sets}${w.sql.replace(/\$(\d+)/g, (_, n) => `$${+n + off}`)}`, [...pk.map((c) => JSON.stringify({ [c]: patch[c] })), ...w.params]); },
    async rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
      await svc(); const keys = Object.keys(args);
      const sql = `select (public.${q(fn)}(${keys.map((k, i) => `${k} => $${i + 1}::${CAST[k] ?? 'text'}`).join(', ')}))::text as v`;
      const r = await db.query<{ v: string | null }>(sql, keys.map((k) => (CAST[k] === 'jsonb' ? JSON.stringify(args[k]) : args[k])));
      const v = r.rows[0]!.v;
      if (v === null || v === '') return null as T;
      try { return JSON.parse(v) as T; } catch { return v as T; }    // uuid -> plain string
    },
  };
}

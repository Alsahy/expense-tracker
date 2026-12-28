import { createClient } from '@supabase/supabase-js';
import type { Row } from './format';
import { orderFor } from './tables';

/** What the backup / restore code needs from the database. Production = Supabase (service role); tests = PGlite. */
export interface DataSource {
  fetchAll(table: string): Promise<Row[]>;
  select(table: string, match?: Row): Promise<Row[]>;
  insert(table: string, row: Row): Promise<Row>;
  update(table: string, match: Row, patch: Row): Promise<void>;
  rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T>;
}

const PAGE = 1000;

export function supabaseSource(url: string, serviceKey: string): DataSource {
  const sb = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const fail = (what: string, e: { message: string }): never => { throw new Error(`${what}: ${e.message}`); };
  return {
    async fetchAll(table) {
      const out: Row[] = [];
      for (let from = 0; ; from += PAGE) {
        let q = sb.from(table).select('*');
        for (const c of orderFor(table)) q = q.order(c, { ascending: true });
        const { data, error } = await q.range(from, from + PAGE - 1);
        if (error) fail(`read ${table}`, error);
        out.push(...((data ?? []) as Row[]));
        if (!data || data.length < PAGE) break;
      }
      return out;
    },
    async select(table, match = {}) {
      const { data, error } = await sb.from(table).select('*').match(match);
      if (error) fail(`read ${table}`, error);
      return (data ?? []) as Row[];
    },
    async insert(table, row) {
      const { data, error } = await sb.from(table).insert(row).select().single();
      if (error) fail(`insert ${table}`, error);
      return data as Row;
    },
    async update(table, match, patch) {
      const { error } = await sb.from(table).update(patch).match(match);
      if (error) fail(`update ${table}`, error);
    },
    async rpc(fn, args) {
      const { data, error } = await sb.rpc(fn, args);
      if (error) fail(`${fn}`, error);
      return data as never;
    },
  };
}

// RLS / privilege matrix, DISCOVERED from the catalog (so a table or function added later is covered automatically):
//  1. every public table has RLS on; anon has no privilege on anything; views are security_invoker
//  2. every SECURITY DEFINER function pins its search_path
//  3. user B runs EVERY callable function with user A's ids and secrets as arguments, and direct reads / writes on every table:
//     A's data must be byte-identical afterwards, and nothing of A's may ever come back to B.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgliteDb } from './testing/pgliteDb';

type Ctx = Awaited<ReturnType<typeof createPgliteDb>>;
let c: Ctx, A: string, B: string;
const ids: { acc: string; acc2: string; cat: string; tx: string; split: string; rate: string } = {} as never;
const SECRET = 'SECRET-A';

const tables = async () => (await c.pg.query<{ relname: string; relkind: string; rls: boolean; reloptions: string[] | null }>(
  `select c.relname, c.relkind, c.relrowsecurity rls, c.reloptions from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','v')`)).rows;

async function snapshotA(): Promise<string> {
  await c.pg.exec('reset role');
  const out: unknown[] = [];
  for (const t of (await tables()).filter((x) => x.relkind === 'r')) {
    const has = (await c.pg.query(`select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name='user_id'`, [t.relname])).rows.length > 0;
    if (!has) continue;
    out.push([t.relname, (await c.pg.query<{ j: unknown }>(`select to_jsonb(x) j from public."${t.relname}" x where user_id=$1 order by 1::text, to_jsonb(x)::text`, [A])).rows.map((r) => r.j)]);
  }
  return JSON.stringify(out);
}

beforeAll(async () => {
  c = await createPgliteDb();
  A = await c.newUser('a@test'); B = await c.newUser('b@test');
  await c.loginAs(A); await c.pg.query('select public.seed_defaults()'); await c.loginAs(B); await c.pg.query('select public.seed_defaults()');
  await c.asSuper(async () => {
    const q = async (sql: string, p: unknown[] = []) => (await c.pg.query<{ id: string }>(sql, p)).rows[0]!.id;
    ids.acc = await q(`select id from accounts where user_id=$1 order by created_at limit 1`, [A]);
    ids.acc2 = await q(`insert into accounts (user_id,name,type,currency_code) values ($1,$2,'cash','EGP') returning id`, [A, `${SECRET}-acct`]);
    ids.cat = await q(`select id from categories where user_id=$1 and system_key='food'`, [A]);
    ids.tx = await q(`insert into transactions (user_id,kind,account_id,amount_minor,category_id,note,client_id) values ($1,'expense',$2,12345,$3,$4,gen_random_uuid()) returning id`, [A, ids.acc, ids.cat, `${SECRET}-note`]);
    ids.split = ids.tx;
    ids.rate = await q(`insert into exchange_rates (user_id,from_currency,to_currency,rate,effective_date) values ($1,'USD','EGP',48,'2026-01-01') returning id`, [A]);
    await c.pg.query(`insert into category_budgets (user_id,category_id,amount_base_minor) values ($1,$2,5000)`, [A, ids.cat]).catch(() => undefined);
  });
}, 90_000);
afterAll(async () => { await c.pg.close(); });

describe('catalog-wide guarantees', () => {
  it('every public table has RLS enabled; every view is security_invoker', async () => {
    await c.pg.exec('reset role');
    for (const t of await tables()) {
      if (t.relkind === 'r') expect(t.rls, `RLS off on table ${t.relname}`).toBe(true);
      else expect((t.reloptions ?? []).join(','), `view ${t.relname} must be security_invoker`).toMatch(/security_invoker=(true|on)/);
    }
  });

  it('anon has NO privilege on any table, view or function in public', async () => {
    await c.pg.exec('reset role');
    for (const t of await tables()) {
      const r = await c.pg.query<{ p: boolean }>(`select has_table_privilege('anon', 'public."${t.relname}"', 'select,insert,update,delete') p`);
      expect(r.rows[0]!.p, `anon can touch ${t.relname}`).toBe(false);
    }
    const fns = (await c.pg.query<{ oid: number; proname: string }>(`select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'`)).rows;
    for (const f of fns) {
      const r = await c.pg.query<{ p: boolean }>(`select has_function_privilege('anon', $1::oid, 'execute') p`, [f.oid]);
      expect(r.rows[0]!.p, `anon can execute public.${f.proname}`).toBe(false);
    }
  });

  it('every SECURITY DEFINER function pins its search_path (no search_path hijacking)', async () => {
    await c.pg.exec('reset role');
    const rows = (await c.pg.query<{ nsp: string; proname: string; cfg: string[] | null }>(
      `select n.nspname nsp, p.proname, p.proconfig cfg from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.prosecdef and n.nspname in ('public','app_private')`)).rows;
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) expect((r.cfg ?? []).some((x) => x.startsWith('search_path=')), `${r.nsp}.${r.proname} lacks a pinned search_path`).toBe(true);
  });

  it('users cannot reach the internal schema or the restore staging tables', async () => {
    await c.loginAs(B);
    for (const sql of [`select * from app_private.bk_tables()`, `select * from public.restore_stages`, `select * from public.restore_stage_rows`, `select * from public.restore_safety_copies`]) {
      await expect(c.pg.query(sql), sql).rejects.toThrow(/permission denied|does not exist/);
    }
  });
});

describe('user B attacks user A', () => {
  it('direct SELECT / UPDATE / DELETE on every table touches 0 of A\'s rows', async () => {
    const before = await snapshotA();
    await c.loginAs(B);
    for (const t of (await tables()).filter((x) => x.relkind === 'r')) {
      const hasUid = (await c.pg.query(`select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name='user_id'`, [t.relname])).rows.length > 0;
      if (!hasUid) continue;
      const sel = await c.pg.query<{ n: number }>(`select count(*)::int n from public."${t.relname}" where user_id=$1`, [A]).then((r) => r.rows[0]!.n, () => 0);
      expect(sel, `B can read A's rows in ${t.relname}`).toBe(0);
      for (const dml of [`update public."${t.relname}" set user_id = user_id where user_id=$1`, `delete from public."${t.relname}" where user_id=$1`]) {
        const n = await c.pg.query(dml, [A]).then((r) => r.affectedRows ?? 0, () => 0);       // permission errors are fine too
        expect(n, `${dml}`).toBe(0);
      }
    }
    expect(await snapshotA()).toBe(before);
  });

  it('B cannot insert rows owned by A in any table it may write to', async () => {
    await c.loginAs(B);
    const attempts: [string, unknown[]][] = [
      [`insert into public.accounts (user_id,name,type,currency_code) values ($1,'x','cash','EGP')`, [A]],
      [`insert into public.categories (user_id,name,kind) values ($1,'x','expense')`, [A]],
      [`insert into public.transactions (user_id,kind,account_id,amount_minor,client_id) values ($1,'expense',$2,1,gen_random_uuid())`, [A, ids.acc]],
      [`insert into public.exchange_rates (user_id,from_currency,to_currency,rate,effective_date) values ($1,'USD','EGP',1,'2026-01-02')`, [A]],
      [`insert into public.backups_meta (user_id,kind,status) values ($1,'manual','requested')`, [A]],
    ];
    for (const [sql, p] of attempts) await expect(c.pg.query(sql, p), sql).rejects.toThrow();
    // ... and B pointing ITS OWN row at A's account / category
    const mine = (await c.pg.query<{ id: string }>(`select id from public.accounts where user_id=$1 limit 1`, [B])).rows[0]!.id;
    await expect(c.pg.query(`insert into public.transactions (user_id,kind,account_id,amount_minor,client_id) values ($1,'expense',$2,1,gen_random_uuid())`, [B, ids.acc])).rejects.toThrow();
    await expect(c.pg.query(`insert into public.transactions (user_id,kind,account_id,amount_minor,category_id,client_id) values ($1,'expense',$2,1,$3,gen_random_uuid())`, [B, mine, ids.cat])).rejects.toThrow();
  });

  it('B calls EVERY public function with A\'s ids: A is untouched and nothing of A\'s comes back', async () => {
    await c.pg.exec('reset role');
    const fns = (await c.pg.query<{ proname: string; args: string[] | null; types: string[]; ndef: number }>(
      `select p.proname, p.proargnames args, string_to_array(pg_get_function_identity_arguments(p.oid), ', ') types, p.pronargdefaults ndef
       from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='public' and p.prokind='f' and has_function_privilege('authenticated', p.oid, 'execute')`)).rows;
    const argTypes = (await c.pg.query<{ proname: string; t: string[] }>(
      `select p.proname, array(select format_type(x, null) from unnest(p.proargtypes) x) t from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`)).rows;
    const typeOf = new Map(argTypes.map((r) => [r.proname, r.t]));
    expect(fns.length).toBeGreaterThan(30);
    const before = await snapshotA();
    const pool = [ids.acc, ids.acc2, ids.cat, ids.tx, ids.rate, A];
    const lit = (type: string, k: number): string => {
      if (type === 'uuid') return `'${pool[k % pool.length]}'::uuid`;
      if (type === 'uuid[]') return `array['${pool[k % pool.length]}']::uuid[]`;
      if (type === 'text') return `'${SECRET}'`;
      if (type === 'integer' || type === 'bigint' || type === 'smallint') return '1';
      if (type === 'numeric') return '1';
      if (type === 'boolean') return 'true';
      if (type === 'date') return `'2026-06-01'::date`;
      if (type.startsWith('timestamp')) return `now()`;
      if (type === 'jsonb' || type === 'json') return `'{"note":"${SECRET}-hijack","amount_minor":999}'::jsonb`;
      return 'null';
    };
    await c.loginAs(B);
    let called = 0;
    for (const f of fns) {
      const names = f.args ?? []; const types = typeOf.get(f.proname) ?? [];
      for (let k = 0; k < pool.length; k++) {
        const call = names.length ? `${f.proname}(${names.map((n, i) => `${n} => ${lit(types[i] ?? 'text', k)}`).join(', ')})` : `${f.proname}()`;
        const res = await c.pg.query(`select to_jsonb(r) j from public.${call} r`).then((r) => JSON.stringify(r.rows), () => null).catch(() => null);
        called++;
        if (res) expect(res.includes(SECRET) || res.includes(A), `public.${f.proname} leaked A's data to B: ${res.slice(0, 200)}`).toBe(false);
      }
      await c.loginAs(B);              // a failed call may leave the session in a transaction error: re-assert identity
    }
    expect(called).toBeGreaterThan(150);
    expect(await snapshotA()).toBe(before);
  }, 180_000);

  it('B cannot see A in the views either', async () => {
    await c.loginAs(B);
    for (const v of (await tables()).filter((x) => x.relkind === 'v')) {
      const rows = (await c.pg.query<Record<string, unknown>>(`select to_jsonb(v) j from public."${v.relname}" v`).catch(() => ({ rows: [] as never[] }))).rows;
      expect(JSON.stringify(rows).includes(A), `${v.relname} shows A`).toBe(false);
    }
  });
});

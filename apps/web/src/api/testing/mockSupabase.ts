// Chainable, recording fake of the parts of supabase-js the repositories use.
//   const m = createMockDb();
//   m.queue('accounts', { data: [row], error: null });     // result of the next from('accounts') chain
//   m.onRpc('create_transaction', { data: row, error: null });
//   await repo.list();  m.chains[0].has('eq', ['is_active', true])
import type { Db } from '../repositories/base';

export interface Result { data: unknown; error: { code?: string; message?: string; details?: string; hint?: string } | null }
export interface Call { method: string; args: unknown[] }
export interface Chain {
  table: string; calls: Call[];
  has(method: string, args?: unknown[]): boolean;
  args(method: string): unknown[] | undefined;
}
type RpcHandler = Result | ((args: unknown) => Result | Promise<Result>);

export function createMockDb() {
  const queues = new Map<string, Result[]>();
  const rpcHandlers = new Map<string, RpcHandler>();
  const chains: Chain[] = [];
  const rpcCalls: { name: string; args: unknown }[] = [];

  const take = (table: string): Result => queues.get(table)?.shift() ?? { data: [], error: null };

  const shape = (res: Result, mode: 'many' | 'single' | 'maybe'): Result => {
    if (res.error || mode === 'many') return res;
    const rows = Array.isArray(res.data) ? res.data : res.data == null ? [] : [res.data];
    if (mode === 'maybe') return { data: rows[0] ?? null, error: null };
    if (rows.length !== 1) return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
    return { data: rows[0], error: null };
  };

  const db = {
    from(table: string) {
      const calls: Call[] = [];
      const chain: Chain = {
        table, calls,
        has: (m, a) => calls.some((c) => c.method === m && (a === undefined || JSON.stringify(c.args) === JSON.stringify(a))),
        args: (m) => calls.find((c) => c.method === m)?.args,
      };
      chains.push(chain);
      let mode: 'many' | 'single' | 'maybe' = 'many';
      const proxy: unknown = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) =>
              Promise.resolve(shape(take(table), mode)).then(ok, bad);
          }
          return (...args: unknown[]) => {
            calls.push({ method: prop, args });
            if (prop === 'single') mode = 'single';
            if (prop === 'maybeSingle') mode = 'maybe';
            return proxy;
          };
        },
      });
      return proxy;
    },
    async rpc(name: string, args?: unknown): Promise<Result> {
      rpcCalls.push({ name, args });
      const h = rpcHandlers.get(name);
      if (!h) return { data: null, error: { code: 'PGRST202', message: `no mock handler for rpc ${name}` } };
      return typeof h === 'function' ? h(args) : h;
    },
  };

  return {
    db: db as unknown as Db,
    chains, rpcCalls,
    queue(table: string, ...results: Result[]) { queues.set(table, [...(queues.get(table) ?? []), ...results]); },
    onRpc(name: string, handler: RpcHandler) { rpcHandlers.set(name, handler); },
    lastRpc: (name?: string) => [...rpcCalls].reverse().find((c) => !name || c.name === name),
  };
}
export const ok = (data: unknown): Result => ({ data, error: null });
export const fail = (message: string, code?: string): Result => ({ data: null, error: { message, code } });

/** minimal fake of supabase.auth */
export function createMockAuth(overrides: Record<string, unknown> = {}) {
  const calls: { fn: string; args: unknown[] }[] = [];
  const session = { access_token: 'a', refresh_token: 'r', user: { id: 'u1', email: 'me@example.com' } };
  const make = (fn: string, def: unknown) => async (...args: unknown[]) => {
    calls.push({ fn, args });
    const o = overrides[fn];
    return typeof o === 'function' ? (o as (...a: unknown[]) => unknown)(...args) : (o ?? def);
  };
  const subs: ((e: string, s: unknown) => void)[] = [];
  const auth = {
    signUp: make('signUp', { data: { session, user: session.user }, error: null }),
    signInWithPassword: make('signInWithPassword', { data: { session, user: session.user }, error: null }),
    signInWithOtp: make('signInWithOtp', { data: {}, error: null }),
    verifyOtp: make('verifyOtp', { data: { session, user: session.user }, error: null }),
    resetPasswordForEmail: make('resetPasswordForEmail', { data: {}, error: null }),
    updateUser: make('updateUser', { data: { user: session.user }, error: null }),
    signOut: make('signOut', { error: null }),
    getSession: make('getSession', { data: { session }, error: null }),
    getUser: make('getUser', { data: { user: session.user }, error: null }),
    onAuthStateChange: (cb: (e: string, s: unknown) => void) => {
      subs.push(cb);
      return { data: { subscription: { unsubscribe: () => { subs.splice(subs.indexOf(cb), 1); } } } };
    },
  };
  const rpcCalls: string[] = [];
  const client = { auth, rpc: async (n: string) => { rpcCalls.push(n); return (overrides.rpc as Result | undefined) ?? { data: null, error: null }; } };
  return { client: client as never, calls, subs, rpcCalls, session };
}

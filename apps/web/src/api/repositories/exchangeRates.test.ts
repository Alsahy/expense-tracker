import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@expense/shared';
import { createMockDb, fail, ok } from '../testing/mockSupabase';
import {
  OpenErApiProvider, createExchangeRateService, createExchangeRatesRepo, type KeyValueStore, type ProviderRates,
  type RateProvider, type StoredRate,
} from './exchangeRates';

const rateRow = (o: Record<string, unknown> = {}) => ({ id: 'r1', from_currency: 'USD', to_currency: 'EGP', rate: '50.0000000000', effective_date: '2026-11-28', source: 'manual', ...o });

describe('exchange rates repository', () => {
  it('list maps rows, keeps rate as string', async () => {
    const m = createMockDb(); m.queue('exchange_rates', ok([rateRow()]));
    const [r] = await createExchangeRatesRepo(m.db).list({ to: 'EGP' });
    expect(r).toEqual({ id: 'r1', from: 'USD', to: 'EGP', rate: '50.0000000000', effectiveDate: '2026-11-28', source: 'manual' });
    expect(m.chains[0]!.has('eq', ['to_currency', 'EGP'])).toBe(true);
  });

  it('lookup: same currency is 1, otherwise get_fx_rate_info; none -> null', async () => {
    const m = createMockDb();
    const repo = createExchangeRatesRepo(m.db);
    expect((await repo.lookup('EGP', 'EGP'))!.rate).toBe('1');
    expect(m.rpcCalls).toHaveLength(0);
    m.onRpc('get_fx_rate_info', ok([{ rate: '0.0200000000', effective_date: '2026-11-20', is_inverse: true }]));
    expect(await repo.lookup('EGP', 'USD', '2026-11-28')).toEqual({ rate: '0.02', effectiveDate: '2026-11-20', isInverse: true });
    expect(m.lastRpc()!.args).toEqual({ p_from: 'EGP', p_to: 'USD', p_date: '2026-11-28' });
    m.onRpc('get_fx_rate_info', ok([]));
    expect(await repo.lookup('EGP', 'SAR')).toBeNull();
  });

  it('upsert validates (positive rate, different currencies) and calls the RPC', async () => {
    const m = createMockDb(); m.onRpc('upsert_exchange_rate', ok(rateRow()));
    const repo = createExchangeRatesRepo(m.db);
    expect(AppError.is(await repo.upsert({ from: 'USD', to: 'EGP', rate: 0 }).catch((e) => e), 'validation')).toBe(true);
    expect(AppError.is(await repo.upsert({ from: 'USD', to: 'USD', rate: 1 }).catch((e) => e), 'validation')).toBe(true);
    expect(m.rpcCalls).toHaveLength(0);
    await repo.upsert({ from: 'USD', to: 'EGP', rate: '50.5' });
    expect(m.lastRpc()!.args).toEqual({ p_from: 'USD', p_to: 'EGP', p_rate: '50.5', p_date: null, p_source: 'manual' });
  });

  it('remove is a soft delete; recompute preview vs apply', async () => {
    const m = createMockDb(); m.queue('exchange_rates', ok([{ id: 'r1' }]));
    await createExchangeRatesRepo(m.db).remove('r1');
    expect(Object.keys(m.chains[0]!.args('update')![0] as object)).toEqual(['deleted_at']);
    m.onRpc('recompute_transaction_fx', ok([{ tx_count: 3, base_before_minor: '1000', base_after_minor: '1100' }]));
    expect(await createExchangeRatesRepo(m.db).recompute('2026-11-01', '2026-11-30', false)).toEqual({ txCount: 3, baseBeforeMinor: 1000, baseAfterMinor: 1100 });
    expect(m.lastRpc()!.args).toEqual({ p_from: '2026-11-01', p_to: '2026-11-30', p_apply: false });
  });

  it('errors are mapped', async () => {
    const m = createMockDb(); m.onRpc('upsert_exchange_rate', fail('currency_inactive: JPY'));
    expect(AppError.is(await createExchangeRatesRepo(m.db).upsert({ from: 'JPY', to: 'EGP', rate: 0.3 }).catch((e) => e), 'currency_inactive')).toBe(true);
  });
});

describe('OpenErApiProvider', () => {
  const resp = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => body }) as Response;
  const good = { result: 'success', base_code: 'EGP', time_last_update_unix: 1795824000, rates: { EGP: 1, USD: 0.02 } };

  it('parses a successful response', async () => {
    const f = vi.fn(async () => resp(200, good));
    const r = await new OpenErApiProvider(f as never).fetchLatest('EGP');
    expect(r.rates.USD).toBe(0.02); expect(r.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((f.mock.calls[0] as unknown[])[0]).toBe('https://open.er-api.com/v6/latest/EGP');
  });
  it('429 -> rate_limited; 500 -> rate_provider_failed; bad body -> rate_provider_failed', async () => {
    const p = (r: Response) => new OpenErApiProvider((async () => r) as never).fetchLatest('EGP').catch((e) => e);
    expect((await p(resp(429, {}))).code).toBe('rate_limited');
    expect((await p(resp(500, {}))).code).toBe('rate_provider_failed');
    expect((await p(resp(200, { result: 'error' }))).code).toBe('rate_provider_failed');
  });
  it('fetch failure / timeout -> network', async () => {
    const boom = new OpenErApiProvider((async () => { throw new TypeError('Failed to fetch'); }) as never);
    expect((await boom.fetchLatest('EGP').catch((e) => e)).code).toBe('network');
    const hang = new OpenErApiProvider(((_u: string, init: { signal: AbortSignal }) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as never, 20);
    expect((await hang.fetchLatest('EGP').catch((e) => e)).code).toBe('network');
  });
});

describe('exchange rate service: cache + fallback', () => {
  const memStore = (): KeyValueStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, get: (k) => data.get(k) ?? null, set: (k, v) => { data.set(k, v); } };
  };
  const api: ProviderRates = { base: 'EGP', asOf: '2026-11-28', rates: { EGP: 1, USD: 0.02, SAR: 0.075 } };
  function setup(over: { provider?: RateProvider; stored?: StoredRate[]; currencies?: string[]; now?: { t: number } } = {}) {
    const upserts: unknown[] = [];
    const clock = over.now ?? { t: Date.UTC(2026, 10, 28, 10) };
    const store = memStore();
    const provider = over.provider ?? { fetchLatest: vi.fn(async () => api) };
    const repo = { list: vi.fn(async () => over.stored ?? []), upsert: vi.fn(async (i: unknown) => { upserts.push(i); return {} as StoredRate; }) };
    const svc = createExchangeRateService({ provider, repo, store, baseCurrency: 'EGP', currencies: () => over.currencies ?? ['USD', 'SAR', 'EGP'], now: () => clock.t, today: () => '2026-11-28' });
    return { svc, upserts, store, provider, repo, clock };
  }

  it('fetches, INVERTS (API gives 1 EGP = 0.02 USD; we store USD->EGP = 50) and saves as api', async () => {
    const { svc, upserts } = setup();
    const r = await svc.refresh();
    expect(r).toMatchObject({ source: 'network', stale: false, upserted: 2, missing: [], error: null, asOf: '2026-11-28' });
    expect(upserts).toEqual([
      { from: 'USD', to: 'EGP', rate: '50', effectiveDate: '2026-11-28', source: 'api' },
      { from: 'SAR', to: 'EGP', rate: '13.3333333333', effectiveDate: '2026-11-28', source: 'api' },
    ]);
  });

  it('uses the cache inside the TTL (no second request) and fetches again after it', async () => {
    const s = setup();
    await s.svc.refresh();
    expect((await s.svc.refresh()).source).toBe('cache');
    expect(s.provider.fetchLatest).toHaveBeenCalledTimes(1);
    s.clock.t += 13 * 3600_000;
    expect((await s.svc.refresh()).source).toBe('network');
    expect(s.provider.fetchLatest).toHaveBeenCalledTimes(2);
    s.clock.t += 60_000;
    await s.svc.refresh({ force: true });
    expect(s.provider.fetchLatest).toHaveBeenCalledTimes(3);
  });

  it('never overwrites a manual rate of the same day', async () => {
    const manual: StoredRate = { id: 'm', from: 'USD', to: 'EGP', rate: '51', effectiveDate: '2026-11-28', source: 'manual' };
    const { svc, upserts } = setup({ stored: [manual] });
    const r = await svc.refresh();
    expect(r.skippedManual).toBe(1); expect(r.upserted).toBe(1);
    expect(upserts).toHaveLength(1);
  });

  it('currencies the API does not know are reported as missing, never guessed', async () => {
    const { svc, upserts } = setup({ currencies: ['USD', 'ZZZ'] });
    const r = await svc.refresh();
    expect(r.missing).toEqual(['ZZZ']); expect(upserts).toHaveLength(1);
  });

  it('offline with an old cache -> falls back to the cache, marked stale, with the error', async () => {
    const s = setup();
    await s.svc.refresh();
    s.clock.t += 13 * 3600_000;
    (s.provider.fetchLatest as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new AppError('network'));
    const r = await s.svc.refresh();
    expect(r).toMatchObject({ source: 'cache', stale: true, asOf: '2026-11-28' });
    expect(r.error!.code).toBe('network');
  });

  it('offline with no cache -> falls back to the LAST STORED rates', async () => {
    const stored: StoredRate[] = [{ id: '1', from: 'USD', to: 'EGP', rate: '49', effectiveDate: '2026-11-20', source: 'api' }];
    const { svc } = setup({ provider: { fetchLatest: async () => { throw new AppError('network'); } }, stored, currencies: ['USD', 'SAR'] });
    const r = await svc.refresh();
    expect(r).toMatchObject({ source: 'stored', stale: true, asOf: '2026-11-20', missing: ['SAR'] });
    expect(r.error!.code).toBe('network');
  });

  it('even when storage is unreachable it does not throw', async () => {
    const { svc, repo } = setup({ provider: { fetchLatest: async () => { throw new AppError('network'); } } });
    repo.list.mockRejectedValue(new AppError('network'));
    const r = await svc.refresh();
    expect(r).toMatchObject({ source: 'stored', stale: true, missing: ['USD', 'SAR'] });
  });

  it('HTTP 429 starts a cool-down: no more requests for 20 minutes', async () => {
    const s = setup({ provider: { fetchLatest: vi.fn(async () => { throw new AppError('rate_limited'); }) } });
    await s.svc.refresh();
    s.clock.t += 5 * 60_000;
    const r = await s.svc.refresh({ force: true });
    expect(s.provider.fetchLatest).toHaveBeenCalledTimes(1);
    expect(r.error!.code).toBe('rate_limited');
    s.clock.t += 20 * 60_000;
    await s.svc.refresh({ force: true });
    expect(s.provider.fetchLatest).toHaveBeenCalledTimes(2);
  });

  it('nothing to fetch when the user only holds the base currency', async () => {
    const { svc, provider } = setup({ currencies: ['EGP'] });
    expect((await svc.refresh()).upserted).toBe(0);
    expect(provider.fetchLatest).not.toHaveBeenCalled();
  });
});

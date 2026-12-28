import { AppError, exchangeRateInputSchema, invertRate, isoDate, normalizeRate, type ExchangeRateInput } from '@expense/shared';
import { callRpc, Db, guard, num, rateStr, unwrap } from './base';

type Row = Record<string, unknown>;
export interface StoredRate { id: string; from: string; to: string; rate: string; effectiveDate: string; source: 'manual' | 'api' }
export interface RateLookup { rate: string; effectiveDate: string; isInverse: boolean }
export interface RecomputeResult { txCount: number; baseBeforeMinor: number; baseAfterMinor: number }

const mapRate = (r: Row): StoredRate => ({
  id: String(r.id), from: String(r.from_currency), to: String(r.to_currency), rate: rateStr(r.rate),
  effectiveDate: String(r.effective_date), source: r.source as StoredRate['source'],
});

export function createExchangeRatesRepo(db: Db) {
  return {
    list: (o: { from?: string; to?: string; since?: string } = {}): Promise<StoredRate[]> => guard(async () => {
      let q = db.from('exchange_rates').select('id,from_currency,to_currency,rate,effective_date,source').is('deleted_at', null);
      if (o.from) q = q.eq('from_currency', o.from);
      if (o.to) q = q.eq('to_currency', o.to);
      if (o.since) q = q.gte('effective_date', isoDate.parse(o.since));
      return (unwrap(await q.order('effective_date', { ascending: false })) as Row[]).map(mapRate);
    }),

    /** the rate in force on `date` (nearest earlier; direct pair first, then the inverse). null = none known */
    lookup: (from: string, to: string, date?: string): Promise<RateLookup | null> => guard(async () => {
      if (from === to) return { rate: '1', effectiveDate: date ?? '', isInverse: false };
      const rows = await callRpc<Row[]>(db, 'get_fx_rate_info', { p_from: from, p_to: to, p_date: date ?? null });
      const r = rows?.[0];
      return r ? { rate: normalizeRate(rateStr(r.rate)), effectiveDate: String(r.effective_date), isInverse: Boolean(r.is_inverse) } : null;
    }),

    /** save a rate for a day (replaces the same day's rate). Never rewrites existing transactions. */
    upsert: (input: ExchangeRateInput): Promise<StoredRate> => guard(async () => {
      const v = exchangeRateInputSchema.parse(input);
      const row = await callRpc<Row>(db, 'upsert_exchange_rate', {
        p_from: v.from, p_to: v.to, p_rate: v.rate, p_date: v.effectiveDate ?? null, p_source: v.source,
      });
      return mapRate(row);
    }),

    remove: (id: string): Promise<void> => guard(async () => {
      const rows = unwrap(await db.from('exchange_rates').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null).select('id')) as Row[];
      if (rows.length === 0) throw new AppError('not_found');
    }),

    /** explicit re-valuation: preview (apply=false) first, then apply after the user confirms */
    recompute: (from: string, to: string, apply: boolean): Promise<RecomputeResult> => guard(async () => {
      isoDate.parse(from); isoDate.parse(to);
      const rows = await callRpc<Row[]>(db, 'recompute_transaction_fx', { p_from: from, p_to: to, p_apply: apply });
      const r = rows?.[0];
      return { txCount: num(r?.tx_count ?? 0), baseBeforeMinor: num(r?.base_before_minor ?? 0), baseAfterMinor: num(r?.base_after_minor ?? 0) };
    }),
  };
}
export type ExchangeRatesRepo = ReturnType<typeof createExchangeRatesRepo>;

// =============================================================================
// Automatic rates from a free API (open.er-api.com). Attribution is REQUIRED by the
// provider terms: show "Rates by Exchange Rate API" (https://www.exchangerate-api.com) in the UI.
// Updates once a day: we ask at most every `ttlMs` (12h), cool down 20 min after HTTP 429.
// =============================================================================
export interface ProviderRates { base: string; asOf: string; rates: Record<string, number> }
export interface RateProvider { fetchLatest(base: string): Promise<ProviderRates> }

export class OpenErApiProvider implements RateProvider {
  constructor(private readonly f: typeof fetch = (...a) => fetch(...a), private readonly timeoutMs = 8000,
              private readonly baseUrl = 'https://open.er-api.com/v6/latest') {}

  async fetchLatest(base: string): Promise<ProviderRates> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.f(`${this.baseUrl}/${encodeURIComponent(base)}`, { signal: ctl.signal });
      if (res.status === 429) throw new AppError('rate_limited', { message: 'provider 429' });
      if (!res.ok) throw new AppError('rate_provider_failed', { message: `HTTP ${res.status}` });
      const j = (await res.json()) as { result?: string; rates?: Record<string, number>; base_code?: string; time_last_update_unix?: number };
      if (j.result !== 'success' || !j.rates || typeof j.rates !== 'object') throw new AppError('rate_provider_failed', { message: 'unexpected response' });
      const asOf = new Date((j.time_last_update_unix ?? Date.now() / 1000) * 1000).toISOString().slice(0, 10);
      return { base: j.base_code ?? base, asOf, rates: j.rates };
    } catch (e) {
      if (e instanceof AppError) throw e;
      const aborted = (e as { name?: string })?.name === 'AbortError';
      throw new AppError('network', { message: aborted ? 'timeout' : String((e as Error)?.message ?? e), cause: e });
    } finally { clearTimeout(timer); }
  }
}

export interface KeyValueStore { get(key: string): string | null | Promise<string | null>; set(key: string, value: string): void | Promise<void> }
export interface RateServiceDeps {
  provider: RateProvider; repo: Pick<ExchangeRatesRepo, 'list' | 'upsert'>; store: KeyValueStore;
  baseCurrency: string; /** currencies the user holds (the base is ignored) */ currencies: () => string[];
  now?: () => number; today?: () => string; ttlMs?: number; cooldownMs?: number;
}
export interface RefreshResult {
  source: 'network' | 'cache' | 'stored'; stale: boolean; asOf: string | null;
  missing: string[]; upserted: number; skippedManual: number; error: AppError | null;
}
interface CacheEntry { fetchedAt: number; asOf: string; base: string; rates: Record<string, number> }
const CACHE_KEY = 'fx.cache.v1', COOLDOWN_KEY = 'fx.cooldownUntil.v1';

export function createExchangeRateService(d: RateServiceDeps) {
  const now = d.now ?? Date.now;
  const today = d.today ?? (() => new Date(now()).toISOString().slice(0, 10));
  const ttl = d.ttlMs ?? 12 * 3600_000;
  const cooldown = d.cooldownMs ?? 20 * 60_000;

  const readCache = async (): Promise<CacheEntry | null> => {
    try { const s = await d.store.get(CACHE_KEY); return s ? (JSON.parse(s) as CacheEntry) : null; } catch { return null; }
  };

  /** turns "1 BASE = r X" into stored rows "X -> BASE" and saves them (manual rates of the same day win) */
  async function apply(c: CacheEntry, wanted: string[]): Promise<Pick<RefreshResult, 'missing' | 'upserted' | 'skippedManual'>> {
    const missing: string[] = []; let upserted = 0, skippedManual = 0;
    const manualToday = new Set((await d.repo.list({ to: d.baseCurrency, since: today() })).filter((r) => r.source === 'manual' && r.effectiveDate === today()).map((r) => r.from));
    for (const ccy of wanted) {
      const r = c.rates[ccy];
      if (typeof r !== 'number' || !(r > 0)) { missing.push(ccy); continue; }
      if (manualToday.has(ccy)) { skippedManual++; continue; }
      await d.repo.upsert({ from: ccy, to: d.baseCurrency, rate: invertRate(r), effectiveDate: today(), source: 'api' });
      upserted++;
    }
    return { missing, upserted, skippedManual };
  }

  return {
    /** never throws: on any failure it falls back to cache, then to the rates already stored in the database */
    async refresh(o: { force?: boolean } = {}): Promise<RefreshResult> {
      const wanted = [...new Set(d.currencies())].filter((c) => c !== d.baseCurrency);
      const cache = await readCache();
      if (wanted.length === 0) return { source: 'cache', stale: false, asOf: cache?.asOf ?? null, missing: [], upserted: 0, skippedManual: 0, error: null };

      const coolUntil = Number((await d.store.get(COOLDOWN_KEY)) ?? 0);
      if (!o.force && cache && cache.base === d.baseCurrency && now() - cache.fetchedAt < ttl) {
        return { source: 'cache', stale: false, asOf: cache.asOf, missing: wanted.filter((c) => !((cache.rates[c] ?? 0) > 0)), upserted: 0, skippedManual: 0, error: null };
      }

      let error: AppError | null = null;
      if (coolUntil > now()) error = new AppError('rate_limited', { message: 'cooldown active' });
      else {
        try {
          const got = await d.provider.fetchLatest(d.baseCurrency);
          const entry: CacheEntry = { fetchedAt: now(), asOf: got.asOf, base: d.baseCurrency, rates: got.rates };
          await d.store.set(CACHE_KEY, JSON.stringify(entry));
          const res = await apply(entry, wanted);
          return { source: 'network', stale: false, asOf: got.asOf, error: null, ...res };
        } catch (e) {
          error = e instanceof AppError ? e : new AppError('rate_provider_failed', { message: String((e as Error)?.message ?? e), cause: e });
          if (error.code === 'rate_limited') await d.store.set(COOLDOWN_KEY, String(now() + cooldown));
        }
      }

      // ---- fallback: cached API answer, then whatever is already stored --------------------
      if (cache && cache.base === d.baseCurrency) {
        const missing = wanted.filter((c) => !((cache.rates[c] ?? 0) > 0));
        return { source: 'cache', stale: true, asOf: cache.asOf, missing, upserted: 0, skippedManual: 0, error };
      }
      try {
        const stored = await d.repo.list({ to: d.baseCurrency });
        const have = new Set(stored.map((r) => r.from));
        const asOf = stored.map((r) => r.effectiveDate).sort().at(-1) ?? null;
        return { source: 'stored', stale: true, asOf, missing: wanted.filter((c) => !have.has(c)), upserted: 0, skippedManual: 0, error };
      } catch {
        return { source: 'stored', stale: true, asOf: null, missing: wanted, upserted: 0, skippedManual: 0, error };
      }
    },
  };
}
export type ExchangeRateService = ReturnType<typeof createExchangeRateService>;

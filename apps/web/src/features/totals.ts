import { convertMinor, type CurrencyRegistry } from '@expense/shared';
import type { RateBook } from './rates';

export interface CurrencyTotal { code: string; balanceMinor: number; rate: string | null; baseMinor: number | null; accounts: number }
export interface Totals { baseCurrency: string; totalBaseMinor: number; byCurrency: CurrencyTotal[]; missing: string[] }

/** Total in the base currency + the detail per currency. A currency with no known rate is listed as missing, never guessed. */
export function computeTotals(accounts: readonly { currencyCode: string; balanceMinor: number }[], rates: RateBook, base: string, registry: CurrencyRegistry): Totals {
  const by = new Map<string, { bal: number; n: number }>();
  for (const a of accounts) { const c = by.get(a.currencyCode) ?? { bal: 0, n: 0 }; c.bal += a.balanceMinor; c.n++; by.set(a.currencyCode, c); }
  const rows: CurrencyTotal[] = [];
  for (const [code, v] of by) {
    const rate = rates.get(code, base) ?? null;
    rows.push({ code, balanceMinor: v.bal, rate: code === base ? '1' : rate, accounts: v.n,
      baseMinor: rate ? convertMinor(v.bal, rate, registry.digits(code), registry.digits(base)) : null });
  }
  rows.sort((a, b) => (a.code === base ? -1 : b.code === base ? 1 : a.code.localeCompare(b.code)));
  return { baseCurrency: base, totalBaseMinor: rows.reduce((s, r) => s + (r.baseMinor ?? 0), 0), byCurrency: rows, missing: rows.filter((r) => r.baseMinor === null).map((r) => r.code) };
}

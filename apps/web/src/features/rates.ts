import { convertMinor, crossRate, invertRate, normalizeRate, type CurrencyRegistry } from '@expense/shared';

export interface RateRow { from: string; to: string; rate: string; effectiveDate: string }

/**
 * In-memory rate lookup built from the stored rates (latest per pair).
 * Order: same currency = 1, direct pair, inverse pair, then through the base currency.
 * Never guesses: a missing pair is `undefined`.
 */
export class RateBook {
  private readonly latest = new Map<string, string>();
  constructor(rows: readonly RateRow[], readonly base: string) {
    const sorted = [...rows].sort((a, b) => (a.effectiveDate < b.effectiveDate ? -1 : 1)); // later rows overwrite
    for (const r of sorted) this.latest.set(`${r.from}>${r.to}`, normalizeRate(r.rate));
  }
  private direct(from: string, to: string): string | undefined {
    const d = this.latest.get(`${from}>${to}`);
    if (d) return d;
    const i = this.latest.get(`${to}>${from}`);
    return i ? invertRate(i) : undefined;
  }
  get(from: string, to: string): string | undefined {
    if (from === to) return '1';
    const d = this.direct(from, to);
    if (d) return d;
    if (from !== this.base && to !== this.base) {
      const a = this.direct(from, this.base), b = this.direct(this.base, to);
      if (a && b) return crossRate(a, b);
    }
    return undefined;
  }
  /** always through the base currency (keeps split parts consistent with how the DB values them) */
  viaBase(from: string, to: string): string | undefined {
    if (from === to) return '1';
    const a = from === this.base ? '1' : this.direct(from, this.base);
    const b = to === this.base ? '1' : this.direct(this.base, to);
    return a && b ? crossRate(a, b) : undefined;
  }
  convert(amountMinor: number, from: string, to: string, registry: CurrencyRegistry): number | undefined {
    const r = this.get(from, to);
    return r ? convertMinor(amountMinor, r, registry.digits(from), registry.digits(to)) : undefined;
  }
}

import { convertMinor, type CreateSplitInput, type CreateTransactionInput } from '@expense/shared';
import type { AccountBalance } from '@/api/repositories';
import type { FormCtx } from '@/features/add/formLogic';
import type { TxRow } from './summary';

/** how a transaction moves account balances (account -> minor delta) */
export function effects(r: Pick<TxRow, 'kind' | 'amountMinor' | 'accountId' | 'toAccountId' | 'toAmountMinor' | 'feeMinor' | 'occurredOn'>, today: string): Map<string, number> {
  const m = new Map<string, number>();
  if (r.occurredOn > today) return m;                    // planned entries do not touch balances yet
  const add = (id: string, d: number) => m.set(id, (m.get(id) ?? 0) + d);
  if (r.kind === 'income') add(r.accountId, r.amountMinor);
  else if (r.kind === 'expense') add(r.accountId, -r.amountMinor);
  else { add(r.accountId, -(r.amountMinor + r.feeMinor)); if (r.toAccountId) add(r.toAccountId, r.toAmountMinor ?? r.amountMinor); }
  return m;
}

export function applyEffects(bal: AccountBalance[], deltas: Map<string, number>[]): AccountBalance[] {
  const total = new Map<string, number>();
  for (const d of deltas) for (const [k, v] of d) total.set(k, (total.get(k) ?? 0) + v);
  return bal.map((b) => (total.has(b.accountId) ? { ...b, balanceMinor: b.balanceMinor + total.get(b.accountId)! } : b));
}
export const negate = (m: Map<string, number>): Map<string, number> => new Map([...m].map(([k, v]) => [k, -v]));

/** the row(s) the UI shows immediately, before the server answers */
export function optimisticRows(input: CreateTransactionInput | CreateSplitInput, mode: 'single' | 'split', ctx: FormCtx): TxRow[] {
  const baseDigits = ctx.registry.digits(ctx.baseCurrency);
  const make = (o: { id: string; kind: TxRow['kind']; accountId: string; amountMinor: number; rate?: string; groupId?: string; categoryId?: string | null; occurredOn?: string; note?: string | null; toAccountId?: string; toAmountMinor?: number; feeMinor?: number }): TxRow => {
    const acc = ctx.accounts.find((a) => a.id === o.accountId)!;
    const rate = acc.currencyCode === ctx.baseCurrency ? '1' : o.rate ?? ctx.rates.get(acc.currencyCode, ctx.baseCurrency) ?? '1';
    const digits = ctx.registry.digits(acc.currencyCode);
    return {
      id: o.id, kind: o.kind, amountMinor: o.amountMinor, currencyCode: acc.currencyCode, fxRateToBase: rate, baseCurrencyCode: ctx.baseCurrency,
      amountBaseMinor: convertMinor(o.amountMinor, rate, digits, baseDigits), accountId: o.accountId, toAccountId: o.toAccountId ?? null,
      toAmountMinor: o.toAmountMinor ?? (o.kind === 'transfer' ? o.amountMinor : null), feeMinor: o.feeMinor ?? 0,
      feeBaseMinor: o.feeMinor ? convertMinor(o.feeMinor, rate, digits, baseDigits) : 0, categoryId: o.categoryId ?? null,
      occurredOn: o.occurredOn ?? ctx.today, note: o.note ?? null, groupId: o.groupId ?? null, clientId: o.id, needsReview: false,
      needsReviewReason: null, deletedAt: null, version: 0, pending: true,
    };
  };
  if (mode === 'split') {
    const s = input as CreateSplitInput;
    return s.parts.map((p, i) => make({ id: i === 0 ? s.clientId : `${s.clientId}:${i}`, kind: s.kind, accountId: p.accountId, amountMinor: p.amountMinor, rate: p.fxRateToBase as string | undefined, groupId: s.clientId, categoryId: s.categoryId, occurredOn: s.occurredOn, note: s.note }));
  }
  const t = input as CreateTransactionInput;
  return [make({
    id: t.clientId, kind: t.kind, accountId: t.accountId, amountMinor: t.amountMinor, rate: t.fxRateToBase as string | undefined,
    categoryId: t.kind === 'transfer' ? null : t.categoryId, occurredOn: t.occurredOn, note: t.note,
    ...(t.kind === 'transfer' ? { toAccountId: t.toAccountId, toAmountMinor: t.toAmountMinor, feeMinor: t.feeMinor } : {}),
  })];
}

export interface TxFilters { from?: string; to?: string; accountId?: string; categoryId?: string; kind?: 'income' | 'expense' | 'transfer'; search?: string; needsReview?: boolean; limit?: number }
export function matchesFilters(r: TxRow, f: TxFilters): boolean {
  if (f.from && r.occurredOn < f.from) return false;
  if (f.to && r.occurredOn > f.to) return false;
  if (f.accountId && r.accountId !== f.accountId && r.toAccountId !== f.accountId) return false;
  if (f.categoryId && r.categoryId !== f.categoryId) return false;
  if (f.kind && r.kind !== f.kind) return false;
  if (f.needsReview !== undefined && r.needsReview !== f.needsReview) return false;
  if (f.search?.trim() && !(r.note ?? '').toLowerCase().includes(f.search.trim().toLowerCase())) return false;
  return true;
}

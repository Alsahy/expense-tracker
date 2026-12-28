// Pure helpers of the Accounts screen (no React): easy to unit-test.
import { convertMinor, normalizeAmountInput, parseAmountInput, type CurrencyRegistry } from '@expense/shared';
import type { RateBook } from '../rates';

export const TYPE_LABEL: Record<string, string> = {
  cash: 'كاش', wallet: 'محفظة موبايل', card: 'فيزا', bank: 'حساب بنكي', prepaid: 'بطاقة مسبقة الدفع',
  savings_circle: 'جمعية', custody: 'عهدة', other: 'غير ذلك',
};
export const BUILTIN_TYPES = Object.keys(TYPE_LABEL);

/** icons a custom type can use (names exist in ui/icons) */
export const TYPE_ICONS = ['wallet', 'piggy-bank', 'landmark', 'hand-coins', 'briefcase', 'gift', 'package', 'plane', 'tag', 'credit-card', 'smartphone', 'banknote'] as const;

export const PALETTE = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#475569'] as const;
export const colorFor = (color: string | null | undefined, index: number): string => color ?? PALETTE[index % PALETTE.length]!;

export interface TypeInfo { id: string; name: string; icon: string | null }
export function typeLabel(a: { type: string; typeId: string | null }, custom: readonly TypeInfo[]): string {
  if (a.typeId) return custom.find((t) => t.id === a.typeId)?.name ?? TYPE_LABEL.other!;
  return TYPE_LABEL[a.type] ?? a.type;
}

/** typed text -> signed minor units (opening balance and "actual balance" may be negative). null = not a valid amount */
export function parseSigned(text: string, digits: number): number | null {
  let t = normalizeAmountInput(text.trim()).replace(/^[−–—]/, '-');
  if (t === '' || t === '-' || t === '.') return null;
  let neg = false;
  if (t.startsWith('-')) { neg = true; t = t.slice(1); }
  try { const n = parseAmountInput(t, digits); return neg ? -n : n; } catch { return null; }
}

/** move one item (drag & drop / the move buttons) */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x!);
  return out;
}

export interface Slice { id: string; name: string; color: string; baseMinor: number; pct: number }
export interface DonutData { slices: Slice[]; totalMinor: number; skipped: { name: string; reason: 'no_rate' | 'not_positive' }[] }

/**
 * Share of each source in the total, in the base currency.
 * Only positive balances can be a slice of a pie; negative ones and sources without a rate are listed in `skipped`
 * (never guessed).
 */
export function donutData(accounts: readonly { id: string; name: string; currencyCode: string; balanceMinor: number; color: string }[],
  rates: RateBook, base: string, registry: CurrencyRegistry): DonutData {
  const slices: Slice[] = []; const skipped: DonutData['skipped'] = [];
  for (const a of accounts) {
    const r = a.currencyCode === base ? '1' : rates.get(a.currencyCode, base);
    if (!r) { skipped.push({ name: a.name, reason: 'no_rate' }); continue; }
    const baseMinor = a.currencyCode === base ? a.balanceMinor : convertMinor(a.balanceMinor, r, registry.digits(a.currencyCode), registry.digits(base));
    if (baseMinor <= 0) { if (a.balanceMinor !== 0) skipped.push({ name: a.name, reason: 'not_positive' }); continue; }
    slices.push({ id: a.id, name: a.name, color: a.color, baseMinor, pct: 0 });
  }
  const totalMinor = slices.reduce((s, x) => s + x.baseMinor, 0);
  for (const s of slices) s.pct = totalMinor > 0 ? (s.baseMinor / totalMinor) * 100 : 0;
  return { slices, totalMinor, skipped };
}

/** difference to book for a reconcile: actual - computed (0 = nothing to do) */
export const reconcileDelta = (actualMinor: number, computedMinor: number): number => actualMinor - computedMinor;

/** how much the current balance moves when the opening balance is edited */
export const openingDelta = (newOpening: number, oldOpening: number): number => newOpening - oldOpening;

import {
  CurrencyRegistry, convertMinor, createTransactionInputSchema, crossRate, effectiveRate, fromMinor, makeCreateSplitSchema,
  makeCreateTransactionSchema, normalizeAmountInput, normalizeRate, parseAmountInput, todayInTimezone, addDays, isRealIsoDate,
  type CreateSplitInput, type CreateTransactionInput, type TransactionContext,
} from '@expense/shared';
import type { RateBook } from '../rates';
import type { LastUsed, PrefsMap } from '../prefs';

export type Kind = 'expense' | 'income' | 'transfer';
export interface AccountView { id: string; name: string; type: string; currencyCode: string; balanceMinor: number; isActive: boolean }
export interface CategoryView { id: string; name: string; kind: 'expense' | 'income'; icon: string | null; isSystem: boolean; systemKey: string | null; excludeFromTotals: boolean }

export interface FormCtx {
  accounts: readonly AccountView[];         // ALL active accounts (same list for income and expense)
  categories: readonly CategoryView[];
  baseCurrency: string;
  registry: CurrencyRegistry;
  rates: RateBook;
  today: string;
}
export interface PartState { accountId: string | null; amountText: string }
export interface FormState {
  kind: Kind;
  amountText: string;
  accountId: string | null;
  toAccountId: string | null;
  toAmountText: string;
  feeText: string;
  categoryId: string | null;
  occurredOn: string;
  note: string;
  rateText: string;            // manual override of "1 unit = ? base"
  split: boolean;
  parts: PartState[];          // additional sources; the main source takes the remainder
}

export const kindCategories = (cats: readonly CategoryView[], kind: Kind): CategoryView[] =>
  kind === 'transfer' ? [] : cats.filter((c) => c.kind === kind && c.systemKey !== 'adjust_expense' && c.systemKey !== 'adjust_income');

export function initialState(ctx: FormCtx, kind: Kind, prefs: PrefsMap, occurredOn = ctx.today): FormState {
  const ids = new Set(ctx.accounts.map((a) => a.id));
  const last: LastUsed = prefs[kind] ?? {};
  const pick = (id?: string) => (id && ids.has(id) ? id : null);
  const accountId = pick(last.accountId) ?? ctx.accounts[0]?.id ?? null;
  const cats = kindCategories(ctx.categories, kind);
  const categoryId = last.categoryId && cats.some((c) => c.id === last.categoryId) ? last.categoryId : null;
  let toAccountId = kind === 'transfer' ? pick(last.toAccountId) : null;
  if (kind === 'transfer' && (!toAccountId || toAccountId === accountId)) toAccountId = ctx.accounts.find((a) => a.id !== accountId)?.id ?? null;
  return { kind, amountText: '', accountId, toAccountId, toAmountText: '', feeText: '', categoryId, occurredOn, note: '', rateText: '', split: false, parts: [], };
}

/** switching the kind keeps the amount, date and note, re-picks source/category from the memory of that kind */
export function switchKind(s: FormState, ctx: FormCtx, kind: Kind, prefs: PrefsMap): FormState {
  const n = initialState(ctx, kind, prefs, s.occurredOn);
  return { ...n, amountText: s.amountText, note: s.note };
}

// ----------------------------------------------------------------- amount pad ---
export type PadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '.' | 'back' | 'clear';
/** edits a decimal text according to the currency's minor-unit digits (no more decimals than the currency has) */
export function padInput(text: string, key: PadKey, digits: number): string {
  if (key === 'clear') return '';
  if (key === 'back') return text.slice(0, -1);
  if (key === '.') {
    if (digits === 0 || text.includes('.')) return text;
    return text === '' ? '0.' : text + '.';
  }
  const dot = text.indexOf('.');
  if (dot >= 0 && text.length - dot - 1 >= digits) return text;
  if (text === '0') return key;                         // no leading zeros
  if (text.replace('.', '').length >= 15) return text;  // far below MAX_SAFE_INTEGER
  return text + key;
}

const parse = (text: string, digits: number): number | null => {
  const t = normalizeAmountInput(text.trim());
  if (t === '' || t === '.') return null;
  try { const n = parseAmountInput(t, digits); return n > 0 ? n : null; } catch { return null; }
};
const parseNonNeg = (text: string, digits: number): number | null => {
  if (text.trim() === '') return 0;
  try { return parseAmountInput(normalizeAmountInput(text.trim()), digits); } catch { return null; }
};

// --------------------------------------------------------------------- derive ---
export interface PartView {
  accountId: string | null; account: AccountView | undefined; isPrimary: boolean;
  amountMinor: number | null; rateToBase: string | null; baseMinor: number | null;
}
export interface Derived {
  account: AccountView | undefined; toAccount: AccountView | undefined;
  digits: number; symbol: string; currencyCode: string | null;
  amountMinor: number | null;
  foreign: boolean; rateLookup: string | null; rate: string | null; rateIsManual: boolean; rateMissing: boolean;
  baseMinor: number | null;
  crossCurrency: boolean; toDigits: number; toSymbol: string; toAmountMinor: number | null; transferRate: string | null; feeMinor: number | null;
  parts: PartView[]; remainderMinor: number | null; splitError: string | null;
}

export function derive(s: FormState, ctx: FormCtx): Derived {
  const acc = ctx.accounts.find((a) => a.id === s.accountId);
  const toAcc = ctx.accounts.find((a) => a.id === s.toAccountId);
  const ccy = acc?.currencyCode ?? null;
  const meta = ccy && ctx.registry.has(ccy) ? ctx.registry.get(ccy) : null;
  const digits = meta?.minorUnitDigits ?? 2;
  const amountMinor = parse(s.amountText, digits);
  const base = ctx.baseCurrency;

  const foreign = !!ccy && ccy !== base;
  const rateLookup = foreign ? ctx.rates.get(ccy!, base) ?? null : null;
  let manual: string | null = null;
  if (foreign && s.rateText.trim() !== '') { try { manual = normalizeRate(normalizeAmountInput(s.rateText.trim())); } catch { manual = null; } }
  const rate = foreign ? manual ?? rateLookup : '1';
  const baseMinor = ccy && amountMinor !== null && rate ? convertMinor(amountMinor, rate, digits, ctx.registry.digits(base)) : null;

  // ---- transfer
  const toMeta = toAcc && ctx.registry.has(toAcc.currencyCode) ? ctx.registry.get(toAcc.currencyCode) : null;
  const toDigits = toMeta?.minorUnitDigits ?? 2;
  const crossCurrency = !!acc && !!toAcc && acc.currencyCode !== toAcc.currencyCode;
  const toAmountMinor = crossCurrency ? parse(s.toAmountText, toDigits) : amountMinor;
  const transferRate = crossCurrency && amountMinor !== null && toAmountMinor !== null ? effectiveRate(amountMinor, digits, toAmountMinor, toDigits) : null;
  const feeMinor = parseNonNeg(s.feeText, digits);

  // ---- split: extra parts are entered in their own currency, the main source takes the remainder
  const baseDigits = ctx.registry.digits(base);
  const parts: PartView[] = [];
  let remainderMinor: number | null = null;
  let splitError: string | null = null;
  if (s.split && acc) {
    let others = 0; let rateGap = false;
    for (const p of s.parts) {
      const a = ctx.accounts.find((x) => x.id === p.accountId);
      const pd = a ? ctx.registry.digits(a.currencyCode) : 2;
      const amt = parse(p.amountText, pd);
      const r = a ? (a.currencyCode === base ? '1' : ctx.rates.viaBase(a.currencyCode, base) ?? null) : null;
      const baseM = a && amt !== null && r ? convertMinor(amt, r, pd, baseDigits) : null;
      parts.push({ accountId: p.accountId, account: a, isPrimary: false, amountMinor: amt, rateToBase: r, baseMinor: baseM });
      if (a && amt !== null) {
        const inPrimary = ctx.rates.viaBase(a.currencyCode, acc.currencyCode);
        if (!inPrimary) rateGap = true; else others += convertMinor(amt, inPrimary, pd, digits);
      }
    }
    if (amountMinor !== null) {
      const left = amountMinor - others;
      remainderMinor = left;
      if (rateGap) splitError = 'مفيش سعر صرف لأحد المصادر. أضفه من الإعدادات.';
      else if (left <= 0) splitError = 'مجموع الأجزاء أكبر من أو يساوي المبلغ الكلي.';
    }
    const pr = foreign ? rate : '1';
    parts.unshift({
      accountId: acc.id, account: acc, isPrimary: true, amountMinor: remainderMinor !== null && remainderMinor > 0 ? remainderMinor : null,
      rateToBase: pr, baseMinor: remainderMinor !== null && remainderMinor > 0 && pr ? convertMinor(remainderMinor, pr, digits, baseDigits) : null,
    });
  }

  return {
    account: acc, toAccount: toAcc, digits, symbol: meta?.symbol ?? '', currencyCode: ccy, amountMinor,
    foreign, rateLookup, rate: rate ?? null, rateIsManual: manual !== null, rateMissing: foreign && !rate, baseMinor,
    crossCurrency, toDigits, toSymbol: toMeta?.symbol ?? '', toAmountMinor, transferRate, feeMinor,
    parts, remainderMinor, splitError,
  };
}

// ----------------------------------------------------------------- submission ---
export type Submission =
  | { ok: true; mode: 'single'; input: CreateTransactionInput; remember: { kind: Kind } & LastUsed }
  | { ok: true; mode: 'split'; input: CreateSplitInput; remember: { kind: Kind } & LastUsed }
  | { ok: false; errors: Record<string, string>; first: string };

const FIELD: Record<string, string> = {
  amountMinor: 'amount', accountId: 'account', toAccountId: 'toAccount', toAmountMinor: 'toAmount', feeMinor: 'fee',
  fxRateToBase: 'rate', occurredOn: 'date', note: 'note', categoryId: 'category', parts: 'split', totalMinor: 'split', totalBaseMinor: 'split',
};

export function txContext(ctx: FormCtx): TransactionContext {
  return {
    accounts: new Map(ctx.accounts.map((a) => [a.id, { currencyCode: a.currencyCode }])),
    baseCurrency: ctx.baseCurrency, registry: ctx.registry,
    getRate: (from, to) => ctx.rates.get(from, to),
  };
}

export function buildSubmission(s: FormState, ctx: FormCtx, newId: () => string): Submission {
  const d = derive(s, ctx);
  const errors: Record<string, string> = {};
  const fail = (field: string, msg: string) => { errors[field] ??= msg; };

  if (!d.account) fail('account', 'اختار المصدر');
  if (d.amountMinor === null) fail('amount', 'اكتب المبلغ');
  if (!isRealIsoDate(s.occurredOn)) fail('date', 'التاريخ غير صالح');
  if (d.rateMissing) fail('rate', `مفيش سعر صرف ${d.currencyCode} ← ${ctx.baseCurrency}. اكتب السعر يدويًا.`);
  if (s.rateText.trim() !== '' && d.foreign && !d.rateIsManual) fail('rate', 'سعر الصرف لازم يكون رقم أكبر من صفر');
  if (s.kind === 'transfer') {
    if (!d.toAccount) fail('toAccount', 'اختار المصدر المستلم');
    else if (d.toAccount.id === s.accountId) fail('toAccount', 'مينفعش تحوّل لنفس المصدر. اختار مصدر تاني.');
    if (d.crossCurrency && d.toAmountMinor === null) fail('toAmount', 'اكتب المبلغ اللي وصل فعليًا');
    if (d.feeMinor === null) fail('fee', 'العمولة غير صحيحة');
  }
  if (s.split) {
    if (d.splitError) fail('split', d.splitError);
    s.parts.forEach((p) => { if (!p.accountId) fail('split', 'اختار المصدر لكل جزء'); else if (parse(p.amountText, ctx.registry.digits(ctx.accounts.find((a) => a.id === p.accountId)?.currencyCode ?? ctx.baseCurrency)) === null) fail('split', 'اكتب مبلغ كل جزء'); });
    const ids = [s.accountId, ...s.parts.map((p) => p.accountId)];
    if (new Set(ids).size !== ids.length) fail('split', 'نفس المصدر متكرر في التقسيم');
  }
  const early = Object.keys(errors).length > 0;
  if (early || !d.account || d.amountMinor === null) return { ok: false, errors, first: Object.keys(errors)[0] ?? 'amount' };

  const note = s.note.trim() === '' ? undefined : s.note.trim();
  const manualRate = d.rateIsManual && d.rate ? d.rate : undefined;
  const clientId = newId();

  // ---------- split
  if (s.kind !== 'transfer' && s.split) {
    const allSame = d.parts.every((p) => p.account!.currencyCode === d.account!.currencyCode);
    const input: CreateSplitInput = {
      clientId, kind: s.kind, categoryId: s.categoryId, occurredOn: s.occurredOn, note,
      parts: d.parts.map((p) => ({
        accountId: p.account!.id, amountMinor: p.amountMinor!,
        ...(p.account!.currencyCode !== ctx.baseCurrency && p.rateToBase ? { fxRateToBase: p.isPrimary && manualRate ? manualRate : p.rateToBase } : {}),
      })),
      ...(allSame ? { totalMinor: d.amountMinor } : { totalBaseMinor: d.baseMinor! }),
    };
    const r = makeCreateSplitSchema(txContext(ctx)).safeParse(input);
    if (!r.success) return fromIssues(r.error.issues);
    return { ok: true, mode: 'split', input, remember: { kind: s.kind, accountId: s.accountId!, categoryId: s.categoryId ?? undefined } };
  }

  // ---------- single
  const base = { clientId, accountId: d.account.id, amountMinor: d.amountMinor, occurredOn: s.occurredOn, note, ...(manualRate ? { fxRateToBase: manualRate } : {}) };
  const input: CreateTransactionInput = s.kind === 'transfer'
    ? { ...base, kind: 'transfer', toAccountId: d.toAccount!.id, ...(d.crossCurrency ? { toAmountMinor: d.toAmountMinor! } : {}), ...(d.feeMinor ? { feeMinor: d.feeMinor } : {}) }
    : { ...base, kind: s.kind, categoryId: s.categoryId };
  const r = makeCreateTransactionSchema(txContext(ctx)).safeParse(input);
  if (!r.success) return fromIssues(r.error.issues);
  return { ok: true, mode: 'single', input, remember: { kind: s.kind, accountId: s.accountId!, categoryId: s.categoryId ?? undefined, toAccountId: s.toAccountId ?? undefined } };
}

function fromIssues(issues: { path: (string | number)[]; message: string }[]): Submission {
  const errors: Record<string, string> = {};
  for (const i of issues) errors[FIELD[String(i.path[0])] ?? 'form'] ??= i.message;
  return { ok: false, errors, first: Object.keys(errors)[0] ?? 'form' };
}

// ---------------------------------------------------------------------- dates ---
export interface DateChip { label: string; value: string }
export const dateChips = (today: string): DateChip[] => [
  { label: 'النهارده', value: today }, { label: 'امبارح', value: addDays(today, -1) }, { label: 'أول امبارح', value: addDays(today, -2) },
];
export const isPlanned = (date: string, today: string): boolean => date > today;
export { todayInTimezone, fromMinor, crossRate };

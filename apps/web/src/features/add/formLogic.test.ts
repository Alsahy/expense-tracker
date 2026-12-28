import { describe, expect, it } from 'vitest';
import { CurrencyRegistry } from '@expense/shared';
import { RateBook } from '../rates';
import { buildSubmission, derive, initialState, padInput, switchKind, type AccountView, type FormCtx, type FormState } from './formLogic';

const acc = (id: string, name: string, c: string, bal = 0): AccountView => ({ id, name, type: 'cash', currencyCode: c, balanceMinor: bal, isActive: true });
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CASH = ID(1), WAL = ID(2), VISA = ID(3), SAR = ID(4), KWD = ID(5);
const cats = [
  { id: ID(10), name: 'أكل', kind: 'expense' as const, icon: null, isSystem: false, systemKey: 'food', excludeFromTotals: false },
  { id: ID(11), name: 'تسوية', kind: 'expense' as const, icon: null, isSystem: true, systemKey: 'adjust_expense', excludeFromTotals: true },
  { id: ID(12), name: 'مرتب', kind: 'income' as const, icon: null, isSystem: false, systemKey: 'salary', excludeFromTotals: false },
];
const rates = new RateBook([{ from: 'USD', to: 'EGP', rate: '50', effectiveDate: '2026-11-28' }, { from: 'SAR', to: 'EGP', rate: '13.3333333333', effectiveDate: '2026-11-28' }], 'EGP');
const ctx = (o: Partial<FormCtx> = {}): FormCtx => ({
  accounts: [acc(CASH, 'كاش', 'EGP', 100000), acc(WAL, 'محفظة', 'EGP', 50000), acc(VISA, 'فيزا', 'USD', 20000), acc(SAR, 'ريال', 'SAR', 10000), acc(KWD, 'كويتي', 'KWD', 5000)],
  categories: cats, baseCurrency: 'EGP', registry: new CurrencyRegistry(), rates, today: '2026-11-28', ...o,
});
let n = 500; const newId = () => ID(n++);
const state = (o: Partial<FormState> = {}, c = ctx()): FormState => ({ ...initialState(c, 'expense', {}), ...o });

describe('amount pad', () => {
  it('builds decimals up to the currency digits only', () => {
    let t = ''; for (const k of ['1', '2', '.', '5', '0', '9'] as const) t = padInput(t, k, 2);
    expect(t).toBe('12.50');
    expect(padInput('', '.', 2)).toBe('0.'); expect(padInput('5', '.', 0)).toBe('5');
    expect(padInput('1.5', '.', 2)).toBe('1.5'); expect(padInput('1.500', '5', 3)).toBe('1.500');
    expect(padInput('0', '7', 2)).toBe('7'); expect(padInput('12', 'back', 2)).toBe('1'); expect(padInput('12', 'clear', 2)).toBe('');
  });
});

describe('initial state remembers the last source/category', () => {
  it('uses memory when valid, otherwise the first account', () => {
    const s = initialState(ctx(), 'expense', { expense: { accountId: WAL, categoryId: ID(10) } });
    expect([s.accountId, s.categoryId]).toEqual([WAL, ID(10)]);
    expect(initialState(ctx(), 'expense', { expense: { accountId: 'gone', categoryId: 'gone' } })).toMatchObject({ accountId: CASH, categoryId: null });
  });
  it('a category of the other kind is not reused; transfer gets two different accounts', () => {
    expect(initialState(ctx(), 'income', { income: { categoryId: ID(10) } }).categoryId).toBeNull();
    const t = initialState(ctx(), 'transfer', { transfer: { accountId: CASH, toAccountId: CASH } });
    expect(t.toAccountId).not.toBe(t.accountId);
  });
  it('switching kind keeps amount/date/note', () => {
    const s = switchKind(state({ amountText: '25', note: 'x', occurredOn: '2026-11-27' }), ctx(), 'income', {});
    expect(s).toMatchObject({ kind: 'income', amountText: '25', note: 'x', occurredOn: '2026-11-27' });
  });
});

describe('derive: currency follows the source, base equivalent, manual rate', () => {
  it('EGP source: no conversion', () => {
    const d = derive(state({ amountText: '125.50' }), ctx());
    expect(d).toMatchObject({ currencyCode: 'EGP', symbol: 'ج.م', foreign: false, amountMinor: 12550, baseMinor: 12550 });
  });
  it('USD source: symbol + base equivalent at the current rate', () => {
    const d = derive(state({ accountId: VISA, amountText: '10.5' }), ctx());
    expect(d).toMatchObject({ currencyCode: 'USD', symbol: '$', foreign: true, rate: '50', rateIsManual: false, amountMinor: 1050, baseMinor: 52500 });
  });
  it('manual rate overrides the lookup (Arabic digits accepted)', () => {
    const d = derive(state({ accountId: VISA, amountText: '10', rateText: '٥٢٫٥' }), ctx());
    expect(d).toMatchObject({ rate: '52.5', rateIsManual: true, baseMinor: 52500 });
  });
  it('3-digit currency (KWD) parses and rejects extra precision', () => {
    expect(derive(state({ accountId: KWD, amountText: '1.5' }), ctx()).amountMinor).toBe(1500);
    expect(derive(state({ accountId: KWD, amountText: '1.5555' }), ctx()).amountMinor).toBeNull();
  });
  it('a missing rate is flagged, never guessed', () => {
    const d = derive(state({ accountId: KWD, amountText: '1' }), ctx());
    expect(d).toMatchObject({ rateMissing: true, baseMinor: null });
  });
});

describe('transfer', () => {
  it('same currency: no received amount needed', () => {
    const s = state({ kind: 'transfer', accountId: CASH, toAccountId: WAL, amountText: '100', feeText: '2.50' });
    const sub = buildSubmission(s, ctx(), newId);
    expect(sub).toMatchObject({ ok: true, mode: 'single', input: { kind: 'transfer', amountMinor: 10000, feeMinor: 250, toAccountId: WAL } });
    expect((sub as { input: object }).input).not.toHaveProperty('toAmountMinor');
  });
  it('cross currency: effective rate from the two amounts; received amount is required', () => {
    const s = state({ kind: 'transfer', accountId: VISA, toAccountId: CASH, amountText: '100', toAmountText: '4950' });
    const d = derive(s, ctx());
    expect(d).toMatchObject({ crossCurrency: true, transferRate: '49.5' });
    expect(buildSubmission(s, ctx(), newId)).toMatchObject({ ok: true, input: { toAmountMinor: 495000 } });
    const missing = buildSubmission({ ...s, toAmountText: '' }, ctx(), newId);
    expect(missing).toMatchObject({ ok: false, errors: { toAmount: 'اكتب المبلغ اللي وصل فعليًا' } });
  });
  it('same account is rejected', () => {
    const r = buildSubmission(state({ kind: 'transfer', accountId: CASH, toAccountId: CASH, amountText: '5' }), ctx(), newId);
    expect(r).toMatchObject({ ok: false, errors: { toAccount: expect.stringContaining('نفس المصدر') } });
  });
});

describe('split across sources', () => {
  it('the main source takes the remainder automatically (same currency, exact total)', () => {
    const s = state({ amountText: '500', split: true, parts: [{ accountId: WAL, amountText: '200' }] });
    const d = derive(s, ctx());
    expect(d.remainderMinor).toBe(30000);
    const sub = buildSubmission(s, ctx(), newId);
    expect(sub).toMatchObject({ ok: true, mode: 'split', input: { totalMinor: 50000, kind: 'expense' } });
    if (sub.ok && sub.mode === 'split') expect(sub.input.parts.map((p) => [p.accountId, p.amountMinor])).toEqual([[CASH, 30000], [WAL, 20000]]);
  });
  it('mixed currencies: extra part in its own currency, total compared in base', () => {
    // total 500 EGP; $2.00 (=100.00 EGP at 50) from the visa; cash takes 400.00
    const s = state({ amountText: '500', split: true, parts: [{ accountId: VISA, amountText: '2' }] });
    const d = derive(s, ctx());
    expect(d.remainderMinor).toBe(40000);
    const sub = buildSubmission(s, ctx(), newId);
    expect(sub).toMatchObject({ ok: true, mode: 'split', input: { totalBaseMinor: 50000 } });
    if (sub.ok && sub.mode === 'split') expect(sub.input.parts[1]).toEqual({ accountId: VISA, amountMinor: 200, fxRateToBase: '50' });
  });
  it('parts bigger than the total, duplicates and empty parts are rejected', () => {
    expect(buildSubmission(state({ amountText: '100', split: true, parts: [{ accountId: WAL, amountText: '100' }] }), ctx(), newId)).toMatchObject({ ok: false, errors: { split: expect.stringContaining('أكبر') } });
    expect(buildSubmission(state({ amountText: '100', split: true, parts: [{ accountId: CASH, amountText: '10' }] }), ctx(), newId)).toMatchObject({ ok: false, errors: { split: expect.stringContaining('متكرر') } });
    expect(buildSubmission(state({ amountText: '100', split: true, parts: [{ accountId: WAL, amountText: '' }] }), ctx(), newId)).toMatchObject({ ok: false });
  });
});

describe('buildSubmission (single)', () => {
  it('minimal expense: just an amount (last account is already chosen)', () => {
    const sub = buildSubmission(state({ amountText: '35' }), ctx(), newId);
    expect(sub).toMatchObject({ ok: true, mode: 'single', input: { kind: 'expense', accountId: CASH, amountMinor: 3500, occurredOn: '2026-11-28' } });
  });
  it('asks for the amount; rejects a bad date', () => {
    expect(buildSubmission(state(), ctx(), newId)).toMatchObject({ ok: false, first: 'amount' });
    expect(buildSubmission(state({ amountText: '5', occurredOn: '2026-02-30' }), ctx(), newId)).toMatchObject({ ok: false, errors: { date: expect.any(String) } });
  });
  it('foreign currency without any rate needs a manual rate; with one it is sent', () => {
    expect(buildSubmission(state({ accountId: KWD, amountText: '1' }), ctx(), newId)).toMatchObject({ ok: false, errors: { rate: expect.stringContaining('اكتب السعر يدويًا') } });
    expect(buildSubmission(state({ accountId: KWD, amountText: '1', rateText: '160' }), ctx(), newId)).toMatchObject({ ok: true, input: { fxRateToBase: '160' } });
  });
  it('remembers what to remember', () => {
    const sub = buildSubmission(state({ amountText: '5', accountId: WAL, categoryId: ID(10) }), ctx(), newId);
    expect(sub).toMatchObject({ ok: true, remember: { kind: 'expense', accountId: WAL, categoryId: ID(10) } });
  });
});

import { describe, expect, it } from 'vitest';
import type { ZodTypeAny } from 'zod';
import {
  CurrencyRegistry, createAccountSchema, createCategorySchema, createSplitInputSchema, createTransactionInputSchema,
  exchangeRateInputSchema, isRealIsoDate, makeCreateSplitSchema, makeCreateTransactionSchema, otpCode, email,
  password, reconcileSchema, rate, todayInTimezone, addDays, updateAccountSchema, updateCategorySchema,
  updateSettingsSchema, updateTransactionPatchSchema, type TransactionContext,
} from '../index';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CASH = id(1), WALLET = id(2), USD = id(3), SAR = id(4), KWD = id(5);
const registry = new CurrencyRegistry();
const accounts = new Map([
  [CASH, { currencyCode: 'EGP' }], [WALLET, { currencyCode: 'EGP' }], [USD, { currencyCode: 'USD' }],
  [SAR, { currencyCode: 'SAR' }], [KWD, { currencyCode: 'KWD' }],
]);
const ctx = (extra: Partial<TransactionContext> = {}): TransactionContext => ({ accounts, baseCurrency: 'EGP', registry, ...extra });

const messages = (schema: ZodTypeAny, input: unknown): string[] => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};
const paths = (schema: ZodTypeAny, input: unknown): string[] => {
  const r = schema.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
};

const expense = (o: Record<string, unknown> = {}) => ({ kind: 'expense', clientId: id(100), accountId: CASH, amountMinor: 1000, ...o });

describe('dates', () => {
  it('validates real calendar dates', () => {
    expect(isRealIsoDate('2026-11-28')).toBe(true);
    expect(isRealIsoDate('2028-02-29')).toBe(true);
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2027-02-29', '26-1-1', 'abc', '2026-11-28T10:00']) {
      expect(isRealIsoDate(bad), bad).toBe(false);
    }
  });
  it('today in a time zone and day arithmetic', () => {
    // 23:30 UTC on Nov 27 is already Nov 28 in Cairo (UTC+2)
    expect(todayInTimezone('Africa/Cairo', new Date('2026-11-27T23:30:00Z'))).toBe('2026-11-28');
    expect(todayInTimezone('UTC', new Date('2026-11-27T23:30:00Z'))).toBe('2026-11-27');
    expect(addDays('2026-11-28', 3)).toBe('2026-12-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('transaction shape rules', () => {
  it('accepts a valid expense / income / transfer', () => {
    expect(createTransactionInputSchema.safeParse(expense({ categoryId: id(9), occurredOn: '2026-11-28', note: ' غدا ' })).success).toBe(true);
    expect(createTransactionInputSchema.safeParse({ kind: 'income', clientId: id(1), accountId: CASH, amountMinor: 5 }).success).toBe(true);
    expect(createTransactionInputSchema.safeParse({ kind: 'transfer', clientId: id(1), accountId: CASH, toAccountId: WALLET, amountMinor: 5 }).success).toBe(true);
  });

  it('trims notes', () => {
    const r = createTransactionInputSchema.parse(expense({ note: '  غدا  ' }));
    expect(r.note).toBe('غدا');
  });

  it('amount must be a positive integer number of minor units', () => {
    expect(messages(createTransactionInputSchema, expense({ amountMinor: 0 }))).toContain('المبلغ لازم يكون أكبر من صفر');
    expect(messages(createTransactionInputSchema, expense({ amountMinor: -5 }))).toContain('المبلغ لازم يكون أكبر من صفر');
    expect(messages(createTransactionInputSchema, expense({ amountMinor: 12.5 }))[0]).toMatch(/عدد صحيح/);
    expect(messages(createTransactionInputSchema, expense({ amountMinor: Number.NaN }))).not.toHaveLength(0);
    expect(messages(createTransactionInputSchema, expense({ amountMinor: '100' }))[0]).toMatch(/رقم/);
    expect(messages(createTransactionInputSchema, expense({ amountMinor: Number.MAX_SAFE_INTEGER + 2 }))[0]).toMatch(/كبير/);
    expect(paths(createTransactionInputSchema, { kind: 'expense', clientId: id(1), accountId: CASH })).toContain('amountMinor');
  });

  it('date must be a real date', () => {
    expect(messages(createTransactionInputSchema, expense({ occurredOn: '2026-02-30' }))[0]).toMatch(/التاريخ غير صالح/);
    expect(messages(createTransactionInputSchema, expense({ occurredOn: '1800-01-01' }))[0]).toMatch(/بعيد/);
    expect(createTransactionInputSchema.safeParse(expense({ occurredOn: '2026-12-31' })).success).toBe(true); // planned entries are allowed
  });

  it('rejects an unknown kind and bad ids', () => {
    expect(messages(createTransactionInputSchema, expense({ kind: 'gift' }))[0]).toMatch(/نوع المعاملة/);
    expect(messages(createTransactionInputSchema, expense({ accountId: 'nope' }))).toContain('المعرّف غير صالح');
    expect(messages(createTransactionInputSchema, expense({ clientId: undefined }))).toContain('المعرّف مطلوب');
  });

  it('a transfer must go between two different accounts', () => {
    const t = { kind: 'transfer', clientId: id(1), accountId: CASH, toAccountId: CASH, amountMinor: 5 };
    expect(messages(createTransactionInputSchema, t)).toContain('مينفعش تحوّل لنفس المصدر. اختار مصدر تاني.');
    expect(paths(createTransactionInputSchema, t)).toContain('toAccountId');
    expect(paths(createTransactionInputSchema, { ...t, toAccountId: undefined })).toContain('toAccountId');
  });

  it('a transfer has no category; a fee cannot be negative', () => {
    const t = { kind: 'transfer', clientId: id(1), accountId: CASH, toAccountId: WALLET, amountMinor: 5 };
    expect(messages(createTransactionInputSchema, { ...t, categoryId: id(9) })).toContain('التحويل ملوش فئة');
    expect(messages(createTransactionInputSchema, { ...t, feeMinor: -1 })[0]).toMatch(/سالب/);
  });

  it('exchange rate must be positive (number, string or Arabic digits)', () => {
    expect(messages(createTransactionInputSchema, expense({ fxRateToBase: 0 }))).toContain('سعر الصرف لازم يكون رقم أكبر من صفر');
    expect(messages(createTransactionInputSchema, expense({ fxRateToBase: -3 }))).toContain('سعر الصرف لازم يكون رقم أكبر من صفر');
    expect(messages(createTransactionInputSchema, expense({ fxRateToBase: 'abc' }))).toContain('سعر الصرف لازم يكون رقم أكبر من صفر');
    expect(createTransactionInputSchema.parse(expense({ fxRateToBase: '50' })).fxRateToBase).toBe('50');
    expect(createTransactionInputSchema.parse(expense({ fxRateToBase: 50.5 })).fxRateToBase).toBe('50.5');
    expect(createTransactionInputSchema.parse(expense({ fxRateToBase: '٥٠٫٥' })).fxRateToBase).toBe('50.5');
    expect(rate.parse('0.01666666666666')).toBe('0.0166666667');
  });
});

describe('transaction rules that need the accounts (context)', () => {
  const schema = makeCreateTransactionSchema(ctx());

  it('currency of the transaction must equal the currency of its account', () => {
    expect(schema.safeParse(expense({ currencyCode: 'EGP' })).success).toBe(true);
    const m = messages(schema, expense({ currencyCode: 'USD' }));
    expect(m[0]).toMatch(/لازم تكون نفس عملة المصدر \(EGP\)/);
    expect(paths(schema, expense({ currencyCode: 'USD' }))).toContain('currencyCode');
  });

  it('account must exist', () => {
    expect(messages(schema, expense({ accountId: id(99) }))).toContain('المصدر مش موجود');
    expect(messages(schema, { kind: 'transfer', clientId: id(1), accountId: CASH, toAccountId: id(99), amountMinor: 5 }))
      .toContain('مصدر الاستلام مش موجود');
  });

  it('cross-currency transfer REQUIRES the received amount', () => {
    const t = { kind: 'transfer', clientId: id(1), accountId: USD, toAccountId: CASH, amountMinor: 20000 };
    expect(messages(schema, t)[0]).toMatch(/USD إلى EGP لازم تدخل فيه المبلغ اللي وصل/);
    expect(paths(schema, t)).toContain('toAmountMinor');
    expect(schema.safeParse({ ...t, toAmountMinor: 1_000_000, fxRateToBase: 50 }).success).toBe(true);
  });

  it('same-currency transfer: received amount (if given) must equal the sent amount', () => {
    const t = { kind: 'transfer', clientId: id(1), accountId: CASH, toAccountId: WALLET, amountMinor: 1000 };
    expect(schema.safeParse(t).success).toBe(true);
    expect(schema.safeParse({ ...t, toAmountMinor: 1000, feeMinor: 50 }).success).toBe(true);
    expect(messages(schema, { ...t, toAmountMinor: 900 })[0]).toMatch(/المبلغ الداخل لازم يساوي الخارج/);
  });

  it('foreign-currency transaction needs a known or explicit rate when a lookup is available', () => {
    const noRates = makeCreateTransactionSchema(ctx({ getRate: () => undefined }));
    const usd = expense({ accountId: USD });
    expect(messages(noRates, usd)[0]).toMatch(/مفيش سعر صرف USD ← EGP/);
    expect(noRates.safeParse({ ...usd, fxRateToBase: 50 }).success).toBe(true);                 // explicit rate wins
    expect(makeCreateTransactionSchema(ctx({ getRate: () => '50' })).safeParse(usd).success).toBe(true);
    expect(makeCreateTransactionSchema(ctx()).safeParse(usd).success).toBe(true);              // no lookup => server decides
    expect(noRates.safeParse(expense()).success).toBe(true);                                   // base currency never needs a rate
  });
});

describe('update patch', () => {
  it('needs at least one field, rejects unknown keys, allows clearing', () => {
    expect(messages(updateTransactionPatchSchema, {})).toContain('مفيش أي تعديل');
    expect(messages(updateTransactionPatchSchema, { currencyCode: 'USD' })[0]).toMatch(/مش مسموح/);
    expect(messages(updateTransactionPatchSchema, { kind: 'income' })[0]).toMatch(/مش مسموح/);
    expect(updateTransactionPatchSchema.parse({ note: null, categoryId: null })).toEqual({ note: null, categoryId: null });
    expect(updateTransactionPatchSchema.parse({ amountMinor: 5, fxRateToBase: '52' })).toEqual({ amountMinor: 5, fxRateToBase: '52' });
    expect(messages(updateTransactionPatchSchema, { amountMinor: 0 })).toContain('المبلغ لازم يكون أكبر من صفر');
  });
});

describe('split payments', () => {
  const part = (accountId: string, amountMinor: number, extra: Record<string, unknown> = {}) => ({ accountId, amountMinor, ...extra });
  const split = (o: Record<string, unknown> = {}) => ({
    clientId: id(200), kind: 'expense', categoryId: id(9), occurredOn: '2026-11-28',
    parts: [part(CASH, 30000), part(WALLET, 20000)], totalMinor: 50000, ...o,
  });
  const schema = makeCreateSplitSchema(ctx());

  it('accepts 300.00 cash + 200.00 wallet = 500.00', () => {
    expect(schema.safeParse(split()).success).toBe(true);
  });

  it('needs 2..20 parts and a total', () => {
    expect(messages(createSplitInputSchema, split({ parts: [part(CASH, 100)] }))).toContain('التقسيم لازم يكون على مصدرين على الأقل');
    expect(messages(createSplitInputSchema, split({ parts: Array.from({ length: 21 }, (_, i) => part(id(i + 10), 1)) }))).toContain('الحد الأقصى 20 جزء');
    expect(messages(createSplitInputSchema, split({ totalMinor: undefined }))[0]).toMatch(/لازم تحدد المبلغ الكلي/);
    expect(messages(createSplitInputSchema, split({ kind: 'transfer' }))[0]).toMatch(/للدخل والمصروف فقط/);
  });

  it('sum of the parts must equal the total (same currency)', () => {
    const m = messages(schema, split({ totalMinor: 49999 }));
    expect(m[0]).toBe('مجموع الأجزاء (500.00) مش بيساوي المبلغ الكلي (499.99).');
    expect(messages(schema, split({ totalMinor: 50001 }))).toHaveLength(1);
  });

  it('a part amount must be positive', () => {
    expect(messages(createSplitInputSchema, split({ parts: [part(CASH, 0), part(WALLET, 100)] }))).toContain('المبلغ لازم يكون أكبر من صفر');
  });

  it('rejects an unknown account and the same account twice', () => {
    expect(paths(schema, split({ parts: [part(CASH, 30000), part(id(99), 20000)] }))).toContain('parts.1.accountId');
    expect(messages(schema, split({ parts: [part(CASH, 30000), part(CASH, 20000)] }))[0]).toMatch(/متكرر/);
  });

  it('parts in different currencies cannot use totalMinor', () => {
    const s = split({ parts: [part(CASH, 10000), part(USD, 100, { fxRateToBase: 60 })], totalMinor: 10100 });
    expect(messages(schema, s)[0]).toMatch(/بعملة الأساس/);
  });

  it('parts in different currencies are compared in the base currency', () => {
    // 100.00 EGP + $1.00 x 60 = 160.00 EGP
    const ok = split({ parts: [part(CASH, 10000), part(USD, 100, { fxRateToBase: 60 })], totalMinor: undefined, totalBaseMinor: 16000 });
    expect(schema.safeParse(ok).success).toBe(true);
    const off = split({ parts: [part(CASH, 10000), part(USD, 100, { fxRateToBase: 60 })], totalMinor: undefined, totalBaseMinor: 16100 });
    expect(messages(schema, off)[0]).toBe('مجموع الأجزاء بعملة الأساس (160.00 EGP) مش بيساوي المبلغ الكلي (161.00 EGP).');
  });

  it('base comparison tolerates rounding (1 minor unit per part, like the database)', () => {
    // 3 parts of $0.01 at 50.5 -> 51 piasters each = 153; total 150 is within 3
    const s = split({
      parts: [part(USD, 1, { fxRateToBase: 50.5 }), part(SAR, 1, { fxRateToBase: 50.5 }), part(CASH, 10)],
      totalMinor: undefined, totalBaseMinor: 112,
    });
    expect(schema.safeParse(s).success).toBe(true);
    expect(schema.safeParse({ ...s, totalBaseMinor: 120 }).success).toBe(false);
  });

  it('works with 0/3-digit currencies when comparing in base', () => {
    // 1.500 KWD x 160 = 240.00 EGP ; + 10.00 EGP = 250.00
    const s = split({ parts: [part(KWD, 1500, { fxRateToBase: 160 }), part(CASH, 1000)], totalMinor: undefined, totalBaseMinor: 25000 });
    expect(schema.safeParse(s).success).toBe(true);
  });

  it('foreign part without a rate is reported on that part', () => {
    const s = split({ parts: [part(CASH, 10000), part(USD, 100)], totalMinor: undefined, totalBaseMinor: 16000 });
    expect(paths(schema, s)).toContain('parts.1.fxRateToBase');
    // a known rate from the lookup fixes it
    const withLookup = makeCreateSplitSchema(ctx({ getRate: (f) => (f === 'USD' ? '60' : undefined) }));
    expect(withLookup.safeParse(s).success).toBe(true);
  });
});

describe('accounts / categories / rates / settings / reconcile', () => {
  it('createAccount: defaults, trims, validates', () => {
    const a = createAccountSchema.parse({ name: '  فيزا دولار ', type: 'card', currencyCode: 'USD' });
    expect(a).toMatchObject({ name: 'فيزا دولار', type: 'card', currencyCode: 'USD', openingBalanceMinor: 0 });
    expect(messages(createAccountSchema, { name: '   ', type: 'cash', currencyCode: 'EGP' })).toContain('الاسم مطلوب');
    expect(messages(createAccountSchema, { name: 'x', type: 'crypto', currencyCode: 'EGP' })).toContain('نوع المصدر غير معروف');
    expect(messages(createAccountSchema, { name: 'x', type: 'cash', currencyCode: 'egp' })[0]).toMatch(/3 حروف كبيرة/);
    expect(messages(createAccountSchema, { name: 'x', type: 'cash', currencyCode: 'EGP', color: 'red' })[0]).toMatch(/#RRGGBB/);
    expect(createAccountSchema.safeParse({ name: 'x', type: 'cash', currencyCode: 'EGP', openingBalanceMinor: -500 }).success).toBe(true);
  });

  it('updateAccount: currency is accepted by the schema (the database locks it once there are transactions)', () => {
    expect(updateAccountSchema.safeParse({ currencyCode: 'USD' }).success).toBe(true);
    expect(messages(updateAccountSchema, { currencyCode: 'usd' })[0]).toMatch(/3 حروف كبيرة/);
    expect(messages(updateAccountSchema, { bogus: 1 })[0]).toMatch(/مش مسموح/);
    expect(messages(updateAccountSchema, {})).toContain('مفيش أي تعديل');
    expect(updateAccountSchema.safeParse({ name: 'جديد', isActive: false }).success).toBe(true);
  });

  it('categories', () => {
    expect(createCategorySchema.safeParse({ name: 'قهوة', kind: 'expense', parentId: id(5) }).success).toBe(true);
    expect(messages(createCategorySchema, { name: 'x', kind: 'transfer' })).toContain('نوع الفئة لازم يكون دخل أو مصروف');
    expect(messages(updateCategorySchema, { kind: 'income' })[0]).toMatch(/مينفعش تعدّل نوع الفئة/);
  });

  it('exchange rate input', () => {
    expect(exchangeRateInputSchema.parse({ from: 'USD', to: 'EGP', rate: '50.25' })).toEqual({ from: 'USD', to: 'EGP', rate: '50.25', source: 'manual' });
    expect(messages(exchangeRateInputSchema, { from: 'USD', to: 'USD', rate: 1 })).toContain('العملتين لازم يكونوا مختلفين');
    expect(messages(exchangeRateInputSchema, { from: 'USD', to: 'EGP', rate: 0 })).toContain('سعر الصرف لازم يكون رقم أكبر من صفر');
    expect(messages(exchangeRateInputSchema, { from: 'USD', to: 'EGP', rate: 5, effectiveDate: '2026-02-30' })[0]).toMatch(/التاريخ/);
  });

  it('settings', () => {
    expect(updateSettingsSchema.safeParse({ baseCurrency: 'USD', timezone: 'Africa/Cairo' }).success).toBe(true);
    expect(messages(updateSettingsSchema, { timezone: 'Mars/Olympus' })).toContain('المنطقة الزمنية غير صحيحة');
    expect(messages(updateSettingsSchema, {})).toContain('مفيش أي تعديل');
  });

  it('reconcile', () => {
    expect(reconcileSchema.safeParse({ accountId: CASH, actualMinor: -500 }).success).toBe(true);
    expect(messages(reconcileSchema, { accountId: CASH, actualMinor: 1.5 })).not.toHaveLength(0);
  });
});

describe('auth input', () => {
  it('email is trimmed and lower-cased', () => {
    expect(email.parse('  Me@Example.COM ')).toBe('me@example.com');
    expect(email.safeParse('not-an-email').success).toBe(false);
  });
  it('password length', () => {
    expect(password.safeParse('1234567').success).toBe(false);
    expect(password.safeParse('12345678').success).toBe(true);
    expect(password.safeParse('x'.repeat(73)).success).toBe(false);
  });
  it('OTP code accepts Arabic digits and spaces', () => {
    expect(otpCode.parse('123456')).toBe('123456');
    expect(otpCode.parse('١٢٣ ٤٥٦')).toBe('123456');
    expect(otpCode.safeParse('12345').success).toBe(false);
    expect(otpCode.safeParse('12345a').success).toBe(false);
  });
});

// In-memory stand-in for the repositories: used by component tests and by the "demo" mode of the app.
import { AppError, CurrencyRegistry, SEED_CURRENCIES, convertMinor, createSplitInputSchema, createTransactionInputSchema, normalizeRate, type CreateSplitInput, type CreateTransactionInput } from '@expense/shared';
import type { AccountBalance, BackupMeta, Category, ExportPayload, RestoreMode, RestorePreview, Transaction } from '@/api/repositories';
import type { AppServices } from '@/data/services';
import { matchesFilters, effects } from '@/data/optimistic';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const FAKE = { cash: uid(1), wallet: uid(2), visa: uid(3), usd: uid(4), sar: uid(5), cats: {} as Record<string, string> };

const CATS: [string, 'expense' | 'income', string, string, boolean][] = [
  ['مواصلات', 'expense', 'bus', 'transport', false], ['أكل وشرب', 'expense', 'utensils', 'food', false], ['بقالة وسوبرماركت', 'expense', 'shopping-cart', 'groceries', false],
  ['فواتير واشتراكات', 'expense', 'receipt', 'bills', false], ['صحة', 'expense', 'heart-pulse', 'health', false], ['ملابس وعناية شخصية', 'expense', 'shirt', 'clothing', false],
  ['ترفيه ورحلات', 'expense', 'plane', 'leisure', false], ['اجتماعيات', 'expense', 'gift', 'social', false], ['رسوم ومصاريف عامة', 'expense', 'landmark', 'fees', false],
  ['ادخار وطوارئ', 'expense', 'piggy-bank', 'savings', true], ['أخرى', 'expense', 'circle-ellipsis', 'other_expense', false], ['تسوية رصيد', 'expense', 'scale', 'adjust_expense', true],
  ['راتب', 'income', 'banknote', 'salary', false], ['فريلانس/شغل مؤقت', 'income', 'briefcase', 'freelance', false], ['مساعدة/هدية', 'income', 'gift', 'gift', false], ['أخرى', 'income', 'circle-ellipsis', 'other_income', false],
];

export interface FakeOptions { latencyMs?: number; today?: string; withData?: boolean; accounts?: 'default' | 'egp-only' }

interface FakeAccount { id: string; name: string; type: string; currencyCode: string; opening: number; typeId?: string | null; isActive?: boolean; sortOrder?: number; color?: string | null; icon?: string | null }

export function createFakeBackend(o: FakeOptions = {}) {
  const registry = new CurrencyRegistry();
  const today = o.today ?? '2026-11-28';
  let ver = 1;
  const wait = () => (o.latencyMs ? new Promise((r) => setTimeout(r, o.latencyMs)) : Promise.resolve());
  const state = {
    failNext: null as AppError | null, down: false,
    calls: [] as { fn: string; args: unknown[] }[],
    accounts: [
      { id: FAKE.cash, name: 'كاش', type: 'cash', currencyCode: 'EGP', opening: 150000 }, { id: FAKE.wallet, name: 'محفظة موبايل', type: 'wallet', currencyCode: 'EGP', opening: 32050 },
      { id: FAKE.visa, name: 'فيزا', type: 'card', currencyCode: 'EGP', opening: 800000 },
      ...(o.accounts === 'egp-only' ? [] : [{ id: FAKE.usd, name: 'فيزا دولار', type: 'card', currencyCode: 'USD', opening: 12000 }, { id: FAKE.sar, name: 'ريال سعودي', type: 'cash', currencyCode: 'SAR', opening: 20000 }]),
    ] as FakeAccount[],
    base: 'EGP',
    budgets: [] as { id: string; name: string; limit: number; spent: number; alert: number }[],
    accountTypes: [] as { id: string; name: string; icon: string | null }[],
    enabled: ['EGP', 'USD', 'SAR', 'EUR', 'AED', 'KWD', 'GBP'] as string[],
    rates: [{ from: 'USD', to: 'EGP', rate: '50', effectiveDate: today }, { from: 'SAR', to: 'EGP', rate: '13.3333333333', effectiveDate: today }],
    txs: [] as Transaction[],
    backups: [] as BackupMeta[],
    stages: new Map<string, { rows: Record<string, Record<string, unknown>[]>; sealed: boolean }>(),
    restores: [] as { mode: RestoreMode; stage: string; safety: string }[],
  };
  const cats: Category[] = CATS.map(([name, kind, icon, key, excl], i) => { const id = uid(100 + i); if (kind === 'expense') FAKE.cats[key] = id; else FAKE.cats[`in_${key}`] = id;
    return { id, name, kind, icon, color: null, parentId: null, isActive: true, sortOrder: i, excludeFromTotals: excl, isSystem: ['fees', 'savings', 'adjust_expense'].includes(key), systemKey: key, version: 1 }; });

  const rateOf = (ccy: string, base = 'EGP', explicit?: string) => ccy === base ? '1' : explicit ? normalizeRate(explicit) : state.rates.find((r) => r.from === ccy && r.to === base)?.rate ?? null;
  const toRow = (p: Partial<Transaction> & Pick<Transaction, 'id' | 'kind' | 'amountMinor' | 'accountId'>): Transaction => {
    const acc = state.accounts.find((a) => a.id === p.accountId);
    if (!acc) throw new AppError('account_not_found');
    const rate = rateOf(acc.currencyCode, state.base, p.fxRateToBase);
    if (!rate) throw new AppError('fx_rate_missing');
    const d = registry.digits(acc.currencyCode), bd = registry.digits(state.base);
    return { currencyCode: acc.currencyCode, fxRateToBase: rate, baseCurrencyCode: state.base, amountBaseMinor: convertMinor(p.amountMinor, rate, d, bd), toAccountId: null, toAmountMinor: null, feeMinor: 0,
      feeBaseMinor: p.feeMinor ? convertMinor(p.feeMinor, rate, d, bd) : 0, categoryId: null, occurredOn: today, note: null, groupId: null, clientId: null, needsReview: false, needsReviewReason: null, deletedAt: null, version: ++ver, ...p };
  };
  const live = () => state.txs.filter((t) => !t.deletedAt);
  const check = async (fn: string, ...args: unknown[]) => { state.calls.push({ fn, args }); await wait(); if (state.down) throw new AppError('network'); if (state.failNext) { const e = state.failNext; state.failNext = null; throw e; } };

  if (o.withData) {
    const add = (p: Parameters<typeof toRow>[0]) => state.txs.push(toRow(p));
    add({ id: uid(900), kind: 'expense', amountMinor: 4500, accountId: FAKE.cash, categoryId: FAKE.cats.food, note: 'فطار فول وطعمية', occurredOn: today });
    add({ id: uid(901), kind: 'expense', amountMinor: 1500, accountId: FAKE.wallet, categoryId: FAKE.cats.transport, note: 'مترو + ميكروباص', occurredOn: today });
    add({ id: uid(902), kind: 'income', amountMinor: 50000, accountId: FAKE.wallet, categoryId: FAKE.cats.in_freelance, note: 'شغل مؤقت', occurredOn: today });
    add({ id: uid(903), kind: 'expense', amountMinor: 20000, accountId: FAKE.cash, categoryId: FAKE.cats.groceries, note: 'سوبرماركت', occurredOn: today, groupId: uid(904) });
    add({ id: uid(905), kind: 'expense', amountMinor: 30000, accountId: FAKE.visa, categoryId: FAKE.cats.groceries, note: 'سوبرماركت', occurredOn: today, groupId: uid(904) });
    add({ id: uid(906), kind: 'expense', amountMinor: 700, accountId: FAKE.usd, categoryId: FAKE.cats.leisure, note: 'اشتراك', occurredOn: '2026-11-27' });
    add({ id: uid(907), kind: 'expense', amountMinor: 12000, accountId: FAKE.cash, categoryId: FAKE.cats.bills, note: 'فاتورة النت', occurredOn: '2026-11-25' });
  }

  const hasTx = (id: string) => state.txs.some((t) => t.accountId === id || t.toAccountId === id);
  const toAccount = (a: FakeAccount, i = 0) => ({ id: a.id, name: a.name, type: a.type, typeId: a.typeId ?? null, currencyCode: a.currencyCode, openingBalanceMinor: a.opening,
    isActive: a.isActive !== false, sortOrder: a.sortOrder ?? i * 10, icon: a.icon ?? null, color: a.color ?? null, version: 1 });
  state.accounts.forEach((a, i) => { a.sortOrder ??= i * 10; });

  const repos = {
    accounts: {
      balances: async (o: { includeInactive?: boolean } = {}): Promise<AccountBalance[]> => { await check('balances');
        return state.accounts.filter((a) => o.includeInactive || a.isActive !== false).map((a, i) => { let bal = a.opening; for (const t of live()) bal += effects(t, today).get(a.id) ?? 0;
          return { accountId: a.id, name: a.name, type: a.type, currencyCode: a.currencyCode, isActive: a.isActive !== false, sortOrder: a.sortOrder ?? i * 10, openingBalanceMinor: a.opening, incomeMinor: 0, expenseMinor: 0, transferInMinor: 0, transferOutMinor: 0, feeMinor: 0, balanceMinor: bal, plannedNetMinor: 0, asOf: today }; })
          .sort((x, y) => x.sortOrder - y.sortOrder); },
      list: async (o: { includeInactive?: boolean } = {}) => { await check('accounts.list');
        return state.accounts.filter((a) => o.includeInactive || a.isActive !== false).map(toAccount).sort((x, y) => x.sortOrder - y.sortOrder); },
      create: async (input: { clientId?: string; name: string; type: string; typeId?: string | null; currencyCode: string; openingBalanceMinor?: number; color?: string }) => { await check('accounts.create', input);
        const name = input.name.trim();
        if (state.accounts.some((a) => a.name.toLowerCase() === name.toLowerCase())) throw new AppError('duplicate');
        if (!registry.has(input.currencyCode) || !registry.get(input.currencyCode).isActive) throw new AppError('currency_inactive');
        const acc: FakeAccount = { id: input.clientId ?? uid(7000 + state.accounts.length), name, type: input.type, typeId: input.typeId ?? null, currencyCode: input.currencyCode,
          opening: input.openingBalanceMinor ?? 0, isActive: true, sortOrder: Math.max(-10, ...state.accounts.map((a) => a.sortOrder ?? 0)) + 10, color: input.color ?? null, icon: null };
        state.accounts.push(acc); return toAccount(acc); },
      update: async (id: string, patch: Record<string, unknown>) => { await check('accounts.update', id, patch);
        const a = state.accounts.find((x) => x.id === id); if (!a) throw new AppError('not_found');
        if (patch.currencyCode !== undefined && patch.currencyCode !== a.currencyCode && hasTx(id)) throw new AppError('account_currency_locked');
        if (typeof patch.name === 'string' && state.accounts.some((x) => x.id !== id && x.name.toLowerCase() === (patch.name as string).trim().toLowerCase())) throw new AppError('duplicate');
        if (patch.name !== undefined) a.name = patch.name as string;
        if (patch.type !== undefined) a.type = patch.type as string;
        if (patch.typeId !== undefined) a.typeId = patch.typeId as string | null;
        if (patch.currencyCode !== undefined) a.currencyCode = patch.currencyCode as string;
        if (patch.openingBalanceMinor !== undefined) a.opening = patch.openingBalanceMinor as number;
        if (patch.color !== undefined) a.color = patch.color as string | null;
        return toAccount(a); },
      setActive: async (id: string, isActive: boolean) => { await check('accounts.setActive', id, isActive);
        const a = state.accounts.find((x) => x.id === id); if (!a) throw new AppError('not_found'); a.isActive = isActive; return toAccount(a); },
      hasTransactions: async (id: string) => { await check('accounts.hasTransactions', id); return hasTx(id); },
      remove: async (id: string) => { await check('accounts.remove', id);
        if (hasTx(id)) throw new AppError('account_has_transactions');
        const n = state.accounts.length; state.accounts = state.accounts.filter((a) => a.id !== id); if (state.accounts.length === n) throw new AppError('not_found'); },
      reorder: async (ids: string[]) => { await check('accounts.reorder', ids); let n = 0;
        ids.forEach((id, i) => { const a = state.accounts.find((x) => x.id === id); if (a && a.sortOrder !== i * 10) { a.sortOrder = i * 10; n++; } }); return n; },
    },
    analytics: fakeAnalytics(check, state, cats),
    backups: fakeBackups(check, state, cats, () => today, (n) => uid(7000 + n)),
    accountTypes: {
      list: async () => { await check('accountTypes.list'); return [...state.accountTypes]; },
      create: async (input: { name: string; icon?: string }) => { await check('accountTypes.create', input);
        if (state.accountTypes.some((t) => t.name.trim().toLowerCase() === input.name.trim().toLowerCase())) throw new AppError('duplicate');
        const t = { id: uid(8000 + state.accountTypes.length), name: input.name.trim(), icon: input.icon ?? null }; state.accountTypes.push(t); return t; },
      remove: async (id: string) => { await check('accountTypes.remove', id);
        if (state.accounts.some((a) => a.typeId === id)) throw new AppError('account_type_in_use');
        state.accountTypes = state.accountTypes.filter((t) => t.id !== id); },
    },
    categories: { list: async () => { await check('categories'); return cats; } },
    settings: {
      get: async () => { await check('settings'); return { baseCurrency: state.base, timezone: 'Africa/Cairo', displayPrefs: {}, version: 1 }; },
      update: async (patch: { baseCurrency?: string }) => { await check('settings.update', patch);
        if (patch.baseCurrency && patch.baseCurrency !== state.base) {
          if (state.txs.length) throw new AppError('base_currency_locked');
          state.base = patch.baseCurrency; if (!state.enabled.includes(state.base)) state.enabled.push(state.base);
        }
        return { baseCurrency: state.base, timezone: 'Africa/Cairo', displayPrefs: {}, version: 1 }; },
      enabledCurrencies: async () => { await check('settings.enabled'); return [...state.enabled].sort(); },
      setCurrencyEnabled: async (code: string, enabled: boolean) => { await check('settings.setEnabled', code, enabled);
        if (!registry.has(code)) throw new AppError('unknown_currency');
        if (enabled && !registry.get(code).isActive) throw new AppError('currency_inactive');
        if (!enabled) { if (code === state.base) throw new AppError('base_currency_cannot_disable'); if (state.accounts.some((a) => a.currencyCode === code)) throw new AppError('currency_in_use'); }
        state.enabled = enabled ? [...new Set([...state.enabled, code])] : state.enabled.filter((c) => c !== code); },
      currencies: async () => SEED_CURRENCIES.map((c) => ({ code: c.code, nameAr: c.nameAr, symbol: c.symbol, minorUnitDigits: c.minorUnitDigits, isActive: c.isActive })),
    },
    exchangeRates: {
      list: async () => state.rates.map((r, i) => ({ id: `r${i}`, ...r, source: (r as { source?: 'manual' | 'api' }).source ?? ('api' as const) })),
      upsert: async (input: { from: string; to: string; rate: string | number; effectiveDate?: string; source?: 'manual' | 'api' }) => { await check('rates.upsert', input);
        const row = { from: input.from, to: input.to, rate: normalizeRate(input.rate), effectiveDate: input.effectiveDate ?? today, source: input.source ?? 'manual' };
        state.rates = [...state.rates.filter((r) => !(r.from === row.from && r.to === row.to && r.effectiveDate === row.effectiveDate)), row] as typeof state.rates;
        return { id: `r${state.rates.length}`, ...row }; },
    },
    reports: {},
    transactions: {
      list: async (f: Parameters<typeof matchesFilters>[1] & { limit?: number } = {}) => { await check('list', f);
        return live().filter((t) => matchesFilters(t, f)).sort((a, b) => (a.occurredOn < b.occurredOn ? 1 : a.occurredOn > b.occurredOn ? -1 : 0)).slice(0, f.limit ?? 500); },
      create: async (input: CreateTransactionInput) => { await check('create', input);
        const v = createTransactionInputSchema.parse(input);
        const dup = state.txs.find((t) => t.clientId === v.clientId); if (dup) return dup;
        const row = toRow({ id: v.clientId, clientId: v.clientId, kind: v.kind, amountMinor: v.amountMinor, accountId: v.accountId, occurredOn: v.occurredOn ?? today, note: v.note ?? null,
          categoryId: v.kind === 'transfer' ? null : v.categoryId ?? null, fxRateToBase: v.fxRateToBase as string | undefined,
          ...(v.kind === 'transfer' ? { toAccountId: v.toAccountId, toAmountMinor: v.toAmountMinor ?? v.amountMinor, feeMinor: v.feeMinor ?? 0 } : {}) });
        state.txs.push(row); return row; },
      createSplit: async (input: CreateSplitInput) => { await check('createSplit', input);
        const v = createSplitInputSchema.parse(input);
        const rows = v.parts.map((p, i) => toRow({ id: i === 0 ? v.clientId : `${v.clientId.slice(0, -2)}${String(i).padStart(2, '0')}`, kind: v.kind, amountMinor: p.amountMinor, accountId: p.accountId, groupId: v.clientId,
          categoryId: v.categoryId ?? null, occurredOn: v.occurredOn ?? today, note: v.note ?? null, fxRateToBase: p.fxRateToBase as string | undefined }));
        state.txs.push(...rows); return rows; },
      update: async (id: string, patch: Record<string, unknown>, baseVersion?: number) => { await check('update', id, patch);
        const i = state.txs.findIndex((t) => t.id === id); if (i < 0) throw new AppError('transaction_not_found');
        const cur = state.txs[i]!; const next = { ...cur, ...patch, version: cur.version + 1 } as Transaction;
        if (patch.amountMinor !== undefined || patch.accountId !== undefined) Object.assign(next, toRow({ ...next }));
        state.txs[i] = next; return { conflict: baseVersion !== undefined && baseVersion !== cur.version, row: next }; },
      updateSplitGroup: async (gid: string, patch: Record<string, unknown>) => { await check('updateSplitGroup', gid, patch);
        let n = 0; state.txs = state.txs.map((t) => (t.groupId === gid ? (n++, { ...t, ...patch }) : t)) as Transaction[]; return n; },
      reconcile: async (input: { accountId: string; actualMinor: number; clientId?: string; note?: string; date?: string }) => { await check('reconcile', input);
        const acc = state.accounts.find((a) => a.id === input.accountId); if (!acc) throw new AppError('account_not_found');
        let bal = acc.opening; for (const t of live()) bal += effects(t, today).get(acc.id) ?? 0;
        const delta = input.actualMinor - bal; if (delta === 0) return null;
        const row = toRow({ id: input.clientId ?? uid(6000 + state.txs.length), clientId: input.clientId ?? null, kind: delta > 0 ? 'income' : 'expense', amountMinor: Math.abs(delta), accountId: acc.id,
          occurredOn: input.date ?? today, note: input.note ?? 'تسوية رصيد', categoryId: delta < 0 ? FAKE.cats.adjust_expense ?? null : null });
        state.txs.push(row); return row; },
      delete: async (id: string) => { await check('delete', id); const g = state.txs.find((t) => t.id === id)?.groupId; let n = 0;
        state.txs = state.txs.map((t) => (!t.deletedAt && (t.id === id || (g && t.groupId === g)) ? (n++, { ...t, deletedAt: 'x' }) : t)); return n; },
      restore: async (id: string) => { await check('restore', id); const g = state.txs.find((t) => t.id === id)?.groupId; let n = 0;
        state.txs = state.txs.map((t) => (t.deletedAt && (t.id === id || (g && t.groupId === g)) ? (n++, { ...t, deletedAt: null }) : t)); return n; },
    },
  };
  let idn = 1;
  const services: AppServices = { repos: repos as never, newId: () => uid(5000 + idn++), now: () => new Date(`${today}T10:00:00Z`) };
  return { services, state, registry, today };
}


// -----------------------------------------------------------------------------------------------
// Analytics fixture: the NUMBERS are computed by SQL (supabase/tests/07_analytics.sql, repo integration test);
// here the UI only needs known inputs, so the fake returns a fixed, hand-checked data set and records the filters it got.
// -----------------------------------------------------------------------------------------------
export const FAKE_REPORT = {
  base: { income: 1950000, expense: 250500, net: 1699500, days: 60, avg: 4175, entries: 9 },
  usd: { income: 10000, expense: 3000 },
  filtered: { expense: 20000 },
};
function fakeAnalytics(check: (fn: string, ...a: unknown[]) => Promise<void>, state: { budgets: { id: string; name: string; limit: number; spent: number; alert: number }[] }, cats: readonly { id: string; name: string }[]) {
  type F = { from: string; to: string; accountIds?: readonly string[]; currency?: string | null };
  const mode = (f: F) => (f.currency === 'USD' ? 'usd' : f.accountIds?.length ? 'filtered' : 'base');
  const cat = (categoryId: string | null, name: string, totalMinor: number, entries: number, percent: number) => ({ categoryId, name, icon: null, color: null, totalMinor, entries, percent });
  return {
    summary: async (f: F) => { await check('analytics.summary', f); const m = mode(f);
      const s = m === 'usd' ? { ...FAKE_REPORT.base, ...FAKE_REPORT.usd } : m === 'filtered' ? { ...FAKE_REPORT.base, expense: FAKE_REPORT.filtered.expense, income: 0, net: -20000 } : FAKE_REPORT.base;
      const inc = 'income' in s ? s.income : 0; const exp = s.expense;
      return { incomeMinor: inc, expenseMinor: exp, netMinor: inc - exp, otherInMinor: 0, otherOutMinor: 7777, entries: s.entries, days: s.days, avgDailyExpenseMinor: Math.round(exp / s.days), currencyCode: f.currency ?? 'EGP' }; },
    byCategory: async (f: F) => { await check('analytics.byCategory', f); const m = mode(f);
      if (m === 'usd') return [cat('c-groc', 'بقالة وسوبرماركت', 3000, 2, 100)];
      if (m === 'filtered') return [cat('c-food', 'أكل وشرب', 20000, 1, 100)];
      return [cat('c-groc', 'بقالة وسوبرماركت', 155000, 2, 61.9), cat('c-food', 'أكل وشرب', 95000, 3, 37.9), cat('c-fees', 'رسوم ومصاريف عامة', 500, 1, 0.2)]; },
    trend: async (f: F, bucket: string) => { await check('analytics.trend', f, bucket); return [{ bucket: f.from, incomeMinor: 0, expenseMinor: 30000 }, { bucket: f.to, incomeMinor: 10000, expenseMinor: 5000 }]; },
    monthly: async (f: F) => { await check('analytics.monthly', f); return [
      { month: '2026-09-01', incomeMinor: 1000000, expenseMinor: 180000, netMinor: 820000 }, { month: '2026-10-01', incomeMinor: 950000, expenseMinor: 70500, netMinor: 879500 },
      { month: '2026-11-01', incomeMinor: 0, expenseMinor: 14000, netMinor: -14000 }]; },
    byAccount: async (f: F) => { await check('analytics.byAccount', f); const names: [string, string, number, number][] = [['كاش', 'EGP', 1400000, 75500], ['محفظة موبايل', 'EGP', 0, 20000], ['فيزا دولار', 'USD', 550000, 155000]];
      return names.filter(([, c]) => !f.currency || c === f.currency).map(([name, c, i, e], k) => ({ accountId: `acc-${k}`, name, type: 'cash', accountCurrency: c, incomeMinor: i, expenseMinor: e, netMinor: i - e, entries: 3 })); },
    entries: async (f: F, o: { categoryId?: string | null; uncategorized?: boolean; sort?: string; limit?: number } = {}) => { await check('analytics.entries', f, o);
      if (o.categoryId === 'c-food') return [
        { entryId: 'e3', txId: 't3', day: '2026-10-02', categoryId: 'c-food', categoryName: 'أكل وشرب', note: 'غدا', amountMinor: 15000, parts: 1, currencyCode: 'EGP' },
        { entryId: 'e2', txId: 't2', day: '2026-09-04', categoryId: 'c-food', categoryName: 'أكل وشرب', note: 'عزومة', amountMinor: 50000, parts: 2, currencyCode: 'EGP' }];
      return [{ entryId: 'e1', txId: 't1', day: '2026-09-03', categoryId: 'c-groc', categoryName: 'بقالة وسوبرماركت', note: 'هايبر', amountMinor: 100000, parts: 1, currencyCode: 'EGP' },
        { entryId: 'e2', txId: 't2', day: '2026-09-04', categoryId: 'c-food', categoryName: 'أكل وشرب', note: 'عزومة', amountMinor: 50000, parts: 2, currencyCode: 'EGP' }]; },
    runway: async (windowDays = 30) => { await check('analytics.runway', windowDays);
      return { baseCurrency: 'EGP', totalBaseMinor: 1500000, avgDailyExpenseMinor: 5000, windowDays, runwayDays: 300, currenciesMissing: 0, oldestRateDate: '2026-11-28', hasExpenses: true }; },
    fxEffect: async () => { await check('analytics.fx'); return [{ currencyCode: 'USD', netMinor: 7000, recordedBaseMinor: 395000, currentBaseMinor: 420000, gainLossBaseMinor: 25000, rateToBase: '60', rateDate: '2026-11-28', rateMissing: false }]; },
    budgets: async (month?: string) => { await check('analytics.budgets', month);
      return state.budgets.map((b) => { const spent = b.spent; const pct = Math.round((spent / b.limit) * 1000) / 10; return { categoryId: b.id, name: b.name, icon: null, color: null, budgetMinor: b.limit, spentMinor: spent, percent: pct, alertPct: b.alert,
        status: (spent > b.limit ? 'over' : spent * 100 >= b.limit * b.alert ? 'near' : 'ok') as 'ok' | 'near' | 'over' }; }); },
    setBudget: async (categoryId: string, amountMinor: number | null, alertPct = 80) => { await check('analytics.setBudget', categoryId, amountMinor, alertPct);
      state.budgets = state.budgets.filter((b) => b.id !== categoryId);
      if (amountMinor) { const c = cats.find((x) => x.id === categoryId); state.budgets.push({ id: categoryId, name: c?.name ?? categoryId, limit: amountMinor, spent: 0, alert: alertPct }); } },
  };
}


// -----------------------------------------------------------------------------------------------
// Backups: a small but REAL model (export -> stage -> preview -> safety copy -> apply) over the fake transactions,
// so the screen's restore flow is tested end to end. The SQL itself is proven by supabase/tests/09 and backups.integration.test.ts.
// -----------------------------------------------------------------------------------------------
type FakeState = { accounts: FakeAccount[]; txs: Transaction[]; backups: BackupMeta[]; stages: Map<string, { rows: Record<string, Record<string, unknown>[]>; sealed: boolean }>; restores: { mode: RestoreMode; stage: string; safety: string }[]; base: string };
function fakeBackups(check: (fn: string, ...a: unknown[]) => Promise<void>, state: FakeState, cats: readonly Category[], today: () => string, mkId: (n: number) => string) {
  const U = 'test-user'; let n = 0; let seq = 1;
  const txRow = (t: Transaction) => ({ id: t.id, user_id: U, kind: t.kind, amount_minor: t.amountMinor, currency_code: t.currencyCode, fx_rate_to_base: t.fxRateToBase, base_currency_code: t.baseCurrencyCode, amount_base_minor: t.amountBaseMinor,
    account_id: t.accountId, to_account_id: t.toAccountId, to_amount_minor: t.toAmountMinor, fee_minor: t.feeMinor, fee_base_minor: t.feeBaseMinor, category_id: t.categoryId, occurred_on: t.occurredOn, note: t.note, group_id: t.groupId,
    client_id: t.clientId, deleted_at: t.deletedAt, seq: seq++, version: t.version });
  const fromRow = (r: Record<string, unknown>): Transaction => ({ id: String(r.id), kind: r.kind as Transaction['kind'], amountMinor: Number(r.amount_minor), currencyCode: String(r.currency_code), fxRateToBase: String(r.fx_rate_to_base), baseCurrencyCode: String(r.base_currency_code),
    amountBaseMinor: Number(r.amount_base_minor), accountId: String(r.account_id), toAccountId: (r.to_account_id as string | null) ?? null, toAmountMinor: (r.to_amount_minor as number | null) ?? null, feeMinor: Number(r.fee_minor ?? 0), feeBaseMinor: Number(r.fee_base_minor ?? 0),
    categoryId: (r.category_id as string | null) ?? null, occurredOn: String(r.occurred_on), note: (r.note as string | null) ?? null, groupId: (r.group_id as string | null) ?? null, clientId: (r.client_id as string | null) ?? null,
    needsReview: false, needsReviewReason: null, deletedAt: (r.deleted_at as string | null) ?? null, version: Number(r.version ?? 1) });
  const balanceOf = (a: FakeAccount, txs: Transaction[]) => a.opening + txs.filter((t) => !t.deletedAt).reduce((s, t) => s + (t.accountId === a.id ? (t.kind === 'income' ? t.amountMinor : -t.amountMinor - t.feeMinor) : 0) + (t.toAccountId === a.id ? (t.toAmountMinor ?? 0) : 0), 0);
  const snapshot = (): ExportPayload => ({ format: 1, user_id: U, taken_at: `${today()}T10:00:00.000Z`, max_seq: seq,
    row_counts: { transactions: state.txs.length, accounts: state.accounts.length }, tables: {
      user_settings: [{ user_id: U, base_currency: state.base }], account_types: [], user_currencies: [],
      accounts: state.accounts.map((a) => ({ id: a.id, user_id: U, name: a.name, type: a.type, currency_code: a.currencyCode, opening_balance_minor: a.opening })),
      categories: cats.map((c) => ({ id: c.id, user_id: U, name: c.name, kind: c.kind })), exchange_rates: [], category_budgets: [], transactions: state.txs.map(txRow) } });
  const diff = (stage: string, mode: RestoreMode): RestorePreview => {
    const st = state.stages.get(stage); if (!st) throw new AppError('stage_not_found');
    const incoming = st.rows.transactions ?? []; const ids = new Set(incoming.map((r) => String(r.id)));
    const cur = new Map(state.txs.map((t) => [t.id, t]));
    const add = incoming.filter((r) => !cur.has(String(r.id))).length;
    const revive = incoming.filter((r) => cur.get(String(r.id))?.deletedAt && !r.deleted_at).length;
    const remove = mode === 'replace' ? state.txs.filter((t) => !t.deletedAt && !ids.has(t.id)).length : 0;
    const change = incoming.filter((r) => { const c = cur.get(String(r.id)); return c && !c.deletedAt && !r.deleted_at && (c.amountMinor !== Number(r.amount_minor) || c.note !== r.note); }).length;
    const after = (() => { const next = new Map(cur); for (const r of incoming) next.set(String(r.id), fromRow(r)); if (mode === 'replace') for (const [id, t] of next) if (!ids.has(id) && !t.deletedAt) next.set(id, { ...t, deletedAt: 'x' }); return [...next.values()]; })();
    const t = (x: number) => ({ in_backup: x, add: 0, revive: 0, change: 0, remove: 0, unchanged: x });
    void t;
    return { mode, tables: { transactions: { inBackup: incoming.length, add, revive, change, remove, unchanged: incoming.length - add - revive - change } },
      balances: state.accounts.map((a) => ({ accountId: a.id, name: a.name, currencyCode: a.currencyCode, beforeMinor: balanceOf(a, state.txs), afterMinor: balanceOf(a, after) })) };
  };
  return {
    list: async (limit = 30) => { await check('backups.list'); return [...state.backups].sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1)).slice(0, limit); },
    requestBackup: async () => { await check('backups.request'); state.backups.push({ id: mkId(++n), kind: 'manual', status: 'requested', takenAt: `${today()}T10:00:00.000Z`, finishedAt: null, sizeBytes: null, checksum: null, rowCounts: {}, error: null, path: null }); },
    exportAll: async () => { await check('backups.export'); return snapshot(); },
    stageCreate: async (source: Record<string, unknown>) => { await check('backups.stageCreate', source); const id = mkId(++n); state.stages.set(id, { rows: {}, sealed: false }); return id; },
    stagePut: async (stage: string, table: string, rows: Record<string, unknown>[]) => { await check('backups.stagePut', table, rows.length); const st = state.stages.get(stage); if (!st) throw new AppError('stage_not_found');
      st.rows[table] = [...(st.rows[table] ?? []), ...rows.filter((r) => r.user_id === U)]; return rows.length; },
    stageSeal: async (stage: string, expected: Record<string, number>) => { await check('backups.stageSeal'); const st = state.stages.get(stage); if (!st) throw new AppError('stage_not_found');
      for (const [t, c] of Object.entries(expected)) if ((st.rows[t]?.length ?? 0) !== c) throw new AppError('stage_incomplete'); st.sealed = true; },
    preview: async (stage: string, mode: RestoreMode) => { await check('backups.preview', mode); if (!state.stages.get(stage)?.sealed) throw new AppError('stage_not_ready'); return diff(stage, mode); },
    takeSafety: async () => { await check('backups.takeSafety'); const id = mkId(++n); state.backups.push({ id, kind: 'pre_restore', status: 'success', takenAt: `${today()}T10:00:00.000Z`, finishedAt: `${today()}T10:00:00.000Z`, sizeBytes: 1000, checksum: 'a'.repeat(64), rowCounts: { transactions: state.txs.length }, error: null, path: `db://${id}` });
      state.stages.set(`safety:${id}`, { rows: { transactions: state.txs.map(txRow) }, sealed: true }); return id; },
    stageFromSafety: async (metaId: string) => { await check('backups.stageFromSafety', metaId); const src = state.stages.get(`safety:${metaId}`); if (!src) throw new AppError('not_found'); const id = mkId(++n); state.stages.set(id, { rows: src.rows, sealed: true }); return id; },
    apply: async (stage: string, mode: RestoreMode, safety: string) => { await check('backups.apply', mode);
      if (!state.backups.some((b) => b.id === safety && b.kind === 'pre_restore' && b.status === 'success')) throw new AppError('safety_backup_required');
      const st = state.stages.get(stage); if (!st?.sealed) throw new AppError('stage_not_ready'); const res = diff(stage, mode);
      const ids = new Set((st.rows.transactions ?? []).map((r) => String(r.id))); const next = new Map(state.txs.map((t) => [t.id, t]));
      for (const r of st.rows.transactions ?? []) next.set(String(r.id), fromRow(r));
      if (mode === 'replace') for (const [id, t] of next) if (!ids.has(id) && !t.deletedAt) next.set(id, { ...t, deletedAt: `${today()}T10:00:00Z` });
      state.txs = [...next.values()]; state.restores.push({ mode, stage, safety }); st.sealed = false; return res; },
    discard: async (stage: string) => { await check('backups.discard'); state.stages.delete(stage); },
  };
}

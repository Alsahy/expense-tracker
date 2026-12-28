// Accounts management against the REAL SQL (migrations on PGlite): custom types, currency lock, delete vs archive,
// reorder, enabled currencies, base-currency lock, overdraft.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AppError } from '@expense/shared';
import { createPgliteDb } from '../testing/pgliteDb';
import { createAccountsRepo } from './accounts';
import { createAccountTypesRepo } from './accountTypes';
import { createExchangeRatesRepo } from './exchangeRates';
import { createSettingsRepo } from './settings';
import { createTransactionsRepo } from './transactions';

type Ctx = Awaited<ReturnType<typeof createPgliteDb>>;
let c: Ctx, user: string;
let accounts: ReturnType<typeof createAccountsRepo>, types: ReturnType<typeof createAccountTypesRepo>, settings: ReturnType<typeof createSettingsRepo>, tx: ReturnType<typeof createTransactionsRepo>;
const code = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x) => x); return e instanceof AppError ? e.code : e ? `other:${String(e)}` : null; };

beforeAll(async () => {
  c = await createPgliteDb();
  user = await c.newUser('mgmt@test');
  await c.loginAs(user);
  accounts = createAccountsRepo(c.db); types = createAccountTypesRepo(c.db); settings = createSettingsRepo(c.db); tx = createTransactionsRepo(c.db);
}, 60_000);
afterAll(async () => { await c.pg.close(); });

describe('base currency lock (runs first: no transactions exist yet)', () => {
  it('can change before the first transaction, is locked after it', async () => {
    expect((await settings.update({ baseCurrency: 'USD' })).baseCurrency).toBe('USD');
    expect((await settings.update({ baseCurrency: 'EGP' })).baseCurrency).toBe('EGP');
    const a = await accounts.create({ name: 'مصدر أول', type: 'cash', currencyCode: 'EGP', clientId: randomUUID() });
    await tx.create({ kind: 'income', clientId: randomUUID(), accountId: a.id, amountMinor: 1000 });
    expect(await code(settings.update({ baseCurrency: 'USD' }))).toBe('base_currency_locked');
    expect((await settings.get())!.baseCurrency).toBe('EGP');
  });
});

describe('enabled currencies', () => {
  it('a new user has the 7 default currencies enabled; the catalogue has the extra ones', async () => {
    expect(await settings.enabledCurrencies()).toEqual(['AED', 'EGP', 'EUR', 'GBP', 'KWD', 'SAR', 'USD']);
    expect((await settings.currencies()).some((x) => x.code === 'TRY' && x.isActive)).toBe(true);
  });
  it('enable / disable, with the DB rules mapped to Arabic errors', async () => {
    await settings.setCurrencyEnabled('TRY', true);
    expect(await settings.enabledCurrencies()).toContain('TRY');
    await settings.setCurrencyEnabled('TRY', false);
    expect(await settings.enabledCurrencies()).not.toContain('TRY');
    expect(await code(settings.setCurrencyEnabled('JPY', true))).toBe('currency_inactive');
    expect(await code(settings.setCurrencyEnabled('ZZZ', true))).toBe('unknown_currency');
    expect(await code(settings.setCurrencyEnabled('EGP', false))).toBe('base_currency_cannot_disable');
    await accounts.create({ name: 'دولار', type: 'card', currencyCode: 'USD' });
    const e = await settings.setCurrencyEnabled('USD', false).catch((x) => x);
    expect(AppError.is(e, 'currency_in_use')).toBe(true); expect(e.messageAr).toMatch(/مستخدمة/);
  });
});

describe('custom account types', () => {
  it('create, use on an account (stored as other + type_id), refuse deletion while in use', async () => {
    const t = await types.create({ name: 'جمعية شغل', icon: 'piggy-bank' });
    const a = await accounts.create({ name: 'جمعية الشغل', type: 'other', typeId: t.id, currencyCode: 'EGP', openingBalanceMinor: 500000 });
    expect(a).toMatchObject({ type: 'other', typeId: t.id });
    expect(await code(types.remove(t.id))).toBe('account_type_in_use');
    expect(await code(types.create({ name: 'جمعية شغل' }))).toBe('duplicate');
    // choosing a built-in type detaches the custom one, and then the type can go
    const back = await accounts.update(a.id, { type: 'bank' });
    expect(back).toMatchObject({ type: 'bank', typeId: null });
    await types.remove(t.id);
    expect((await types.list()).some((x) => x.id === t.id)).toBe(false);
  });
});

describe('currency lock, archive vs delete', () => {
  it('currency can change while the account has no transactions, never after', async () => {
    const a = await accounts.create({ name: 'متغير', type: 'cash', currencyCode: 'EGP' });
    expect((await accounts.update(a.id, { currencyCode: 'EUR' })).currencyCode).toBe('EUR');
    expect(await accounts.hasTransactions(a.id)).toBe(false);
    await createExchangeRatesRepo(c.db).upsert({ from: 'EUR', to: 'EGP', rate: '55' });
    const t = await tx.create({ kind: 'income', clientId: randomUUID(), accountId: a.id, amountMinor: 100 });
    expect(await accounts.hasTransactions(a.id)).toBe(true);
    const e = await accounts.update(a.id, { currencyCode: 'USD' }).catch((x) => x);
    expect(AppError.is(e, 'account_currency_locked')).toBe(true); expect(e.messageAr).toMatch(/عملة مصدر عليه معاملات/);
    // EDGE: a soft-deleted transaction still locks the currency and still blocks the delete
    await tx.delete(t.id);
    expect(await accounts.hasTransactions(a.id)).toBe(true);
    expect(await code(accounts.update(a.id, { currencyCode: 'USD' }))).toBe('account_currency_locked');
  });

  it('EDGE: deleting a source that has transactions is refused by the DB itself (not only the UI); archiving works; history stays', async () => {
    const a = await accounts.create({ name: 'عليه معاملات', type: 'cash', currencyCode: 'EGP' });
    await tx.create({ kind: 'expense', clientId: randomUUID(), accountId: a.id, amountMinor: 10 });
    const e = await accounts.remove(a.id).catch((x) => x);
    expect(AppError.is(e, 'account_has_transactions')).toBe(true); expect(e.messageAr).toMatch(/أرشفة/);
    const arch = await accounts.setActive(a.id, false);
    expect(arch.isActive).toBe(false);
    expect((await accounts.list()).some((x) => x.id === a.id)).toBe(false);                    // hidden from pickers
    expect((await accounts.list({ includeInactive: true })).some((x) => x.id === a.id)).toBe(true);
    expect((await tx.list({ accountId: a.id })).length).toBe(1);                                // history kept
    expect((await accounts.setActive(a.id, true)).isActive).toBe(true);
  });

  it('a source without transactions is deleted for good', async () => {
    const a = await accounts.create({ name: 'فاضي', type: 'cash', currencyCode: 'EGP' });
    expect(await accounts.hasTransactions(a.id)).toBe(false);
    await accounts.remove(a.id);
    expect(await accounts.get(a.id)).toBeNull();
    expect(await code(accounts.remove(a.id))).toBe('not_found');
  });
});

describe('reorder', () => {
  it('ONE atomic call; order is read back; unchanged order touches nothing; foreign ids are ignored', async () => {
    const list = (await accounts.list()).map((a) => a.id);
    const reversed = [...list].reverse();
    expect(await accounts.reorder(reversed)).toBeGreaterThan(0);
    expect((await accounts.list()).map((a) => a.id)).toEqual(reversed);
    expect(await accounts.reorder(reversed)).toBe(0);
    expect(await accounts.reorder([randomUUID(), ...reversed])).toBeGreaterThan(0);              // unknown id is skipped, others still saved
    expect((await accounts.list()).map((a) => a.id).sort()).toEqual([...list].sort());
  });
});

describe('overdraft & reconcile in the source currency', () => {
  it('EDGE: a transfer larger than the balance is accepted (warning is a UI concern); the balance goes negative', async () => {
    const a = await accounts.create({ name: 'صغير', type: 'cash', currencyCode: 'EGP', openingBalanceMinor: 1000 });
    const b = await accounts.create({ name: 'كبير', type: 'cash', currencyCode: 'EGP' });
    await tx.create({ kind: 'transfer', clientId: randomUUID(), accountId: a.id, toAccountId: b.id, amountMinor: 5000 });
    const bal = await accounts.balances();
    expect(bal.find((x) => x.accountId === a.id)!.balanceMinor).toBe(-4000);
    expect(bal.find((x) => x.accountId === b.id)!.balanceMinor).toBe(5000);
  });

  it('transfer to the same source is refused locally and by the DB', async () => {
    const a = (await accounts.list())[0]!;
    expect(await code(tx.create({ kind: 'transfer', clientId: randomUUID(), accountId: a.id, toAccountId: a.id, amountMinor: 1 }))).toBe('validation');
  });

  it('reconcile of a USD account is expressed in USD cents', async () => {
    const usd = (await accounts.list()).find((a) => a.currencyCode === 'USD')!;
    await createExchangeRatesRepo(c.db).upsert({ from: 'USD', to: 'EGP', rate: '50' });
    await tx.create({ kind: 'income', clientId: randomUUID(), accountId: usd.id, amountMinor: 12345 });
    const adj = await tx.reconcile({ accountId: usd.id, actualMinor: 12000, note: 'فرق' });
    expect(adj).toMatchObject({ kind: 'expense', amountMinor: 345, currencyCode: 'USD', note: 'فرق' });
    expect(adj!.amountBaseMinor).toBe(17250);                                                     // 3.45 USD x 50 EGP
    expect((await accounts.balances()).find((x) => x.accountId === usd.id)!.balanceMinor).toBe(12000);
  });
});

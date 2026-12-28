import { describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AppError } from '@expense/shared';
import { FAKE } from '@/testing/fakeRepos';
import { renderApp } from '@/testing/harness';

const clean = (s: string | null | undefined) => (s ?? '').replace(/[‎‏‪-‮⁦-⁩ ]/g, ' ').replace(/\s+/g, ' ').trim();
const rowOf = (name: string) => screen.getAllByTestId('account-row').find((r) => r.getAttribute('data-account') === name)!;
const rowNames = () => screen.getAllByTestId('account-row').map((r) => r.getAttribute('data-account'));

async function openAccounts(o: Parameters<typeof renderApp>[0] = { withData: true }) {
  const app = await renderApp(o);
  await app.user.click(screen.getByRole('button', { name: /المصادر/ }));
  await screen.findByTestId('accounts-screen');
  await screen.findAllByTestId('account-row');
  return app;
}
const pickerNames = (label: string) => within(screen.getByRole('radiogroup', { name: label })).getAllByRole('radio').map((r) => clean(r.textContent));

describe('Accounts screen: list & summary', () => {
  it('shows every active source with its own-currency balance, its type, and the grand total', async () => {
    await openAccounts();
    expect(rowNames()).toEqual(['كاش', 'محفظة موبايل', 'فيزا', 'فيزا دولار', 'ريال سعودي']);
    expect(clean(rowOf('فيزا دولار').textContent)).toMatch(/فيزا · USD/);
    expect(clean(rowOf('فيزا دولار').textContent)).toMatch(/113\.00 \$/);          // 120.00 - 7.00, in its own currency
    expect(clean(rowOf('محفظة موبايل').textContent)).toMatch(/حساب|محفظة موبايل/);
    expect(clean(screen.getByTestId('accounts-total').textContent)).toMatch(/[\d,]+\.\d\d/);
  });

  it('breaks the total down per currency: EGP + USD + SAR', async () => {
    await openAccounts();
    const t = clean(screen.getByTestId('accounts-breakdown').textContent);
    expect(t).toMatch(/ج\.م/); expect(t).toMatch(/\$/); expect(t).toMatch(/ر\.س/);
    expect(t.split('+')).toHaveLength(3);
  });

  it('draws a donut with one slice per positive source and a legend that sums to 100%', async () => {
    await openAccounts();
    expect(screen.getAllByTestId('donut-slice')).toHaveLength(5);
    const pcts = within(screen.getByTestId('donut-legend')).getAllByRole('listitem').map((li) => parseFloat(clean(li.textContent).match(/([\d.]+)%/)![1]!));
    expect(pcts.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 0);
    expect(screen.getByRole('img', { name: /توزيع الرصيد/ })).toBeInTheDocument();
  });

  it('with no active sources shows an empty state with an add button', async () => {
    const app = await openAccounts({ accounts: 'egp-only' });
    for (const n of ['كاش', 'محفظة موبايل', 'فيزا']) {
      await app.user.click(within(rowOf(n)).getByRole('button', { name: /تعديل/ }));
      await app.user.click(await screen.findByRole('button', { name: /أرشفة المصدر/ }));
      await waitFor(() => expect(screen.queryByTestId('account-sheet')).not.toBeInTheDocument());
    }
    expect(await screen.findByText('مفيش مصادر نشطة')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'إضافة مصدر' })).toBeInTheDocument();
  });
});

describe('Accounts screen: add / edit', () => {
  it('a new USD source appears at once in the income, expense AND transfer pickers', async () => {
    const app = await openAccounts();
    await app.user.click(screen.getByRole('button', { name: /مصدر جديد/ }));
    await app.user.type(screen.getByLabelText('اسم المصدر'), 'فيزا يورو');
    await app.user.selectOptions(screen.getByLabelText('نوع المصدر'), 'card');
    await app.user.selectOptions(screen.getByLabelText('عملة المصدر'), 'EUR');
    await app.user.type(screen.getByLabelText('الرصيد الافتتاحي'), '300');
    await app.user.click(screen.getByRole('button', { name: 'إضافة المصدر' }));
    await waitFor(() => expect(screen.queryByTestId('account-sheet')).not.toBeInTheDocument());
    expect(rowNames()).toContain('فيزا يورو');
    expect(clean(rowOf('فيزا يورو').textContent)).toMatch(/300\.00 €/);

    await app.user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
    await screen.findByRole('dialog');
    for (const kind of ['مصروف', 'دخل']) {
      await app.user.click(screen.getByRole('radio', { name: kind }));
      expect(pickerNames('المصدر').some((t) => t.includes('فيزا يورو'))).toBe(true);
    }
    await app.user.click(screen.getByRole('radio', { name: 'تحويل' }));
    expect(pickerNames('المصدر').some((t) => t.includes('فيزا يورو'))).toBe(true);
    expect(pickerNames('المصدر المستلم').length).toBeGreaterThan(0);
  });

  it('renaming a source updates the pickers immediately', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('كاش')).getByRole('button', { name: /تعديل/ }));
    const input = screen.getByLabelText('اسم المصدر');
    await app.user.clear(input); await app.user.type(input, 'كاش البيت');
    await app.user.click(screen.getByRole('button', { name: 'حفظ التعديل' }));
    await waitFor(() => expect(screen.queryByTestId('account-sheet')).not.toBeInTheDocument());
    await app.user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
    await screen.findByRole('dialog');
    expect(pickerNames('المصدر').some((t) => t.includes('كاش البيت'))).toBe(true);
  });

  it('a custom source type can be created inline, chosen, and shows as the account type', async () => {
    const app = await openAccounts();
    await app.user.click(screen.getByRole('button', { name: /مصدر جديد/ }));
    await app.user.type(screen.getByLabelText('اسم المصدر'), 'جمعية الشغل');
    await app.user.selectOptions(screen.getByLabelText('نوع المصدر'), '__new__');
    await app.user.type(screen.getByLabelText('اسم النوع الجديد'), 'جمعية شغل');
    await app.user.click(screen.getByRole('button', { name: 'إضافة النوع' }));
    await waitFor(() => expect((screen.getByLabelText('نوع المصدر') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('جمعية شغل'));
    await app.user.click(screen.getByRole('button', { name: 'إضافة المصدر' }));
    await waitFor(() => expect(screen.queryByTestId('account-sheet')).not.toBeInTheDocument());
    expect(clean(rowOf('جمعية الشغل').textContent)).toMatch(/جمعية شغل · EGP/);
    expect(app.backend.state.accounts.find((a) => a.name === 'جمعية الشغل')).toMatchObject({ type: 'other', typeId: expect.any(String) });
  });

  it('a duplicate name is refused with a clear message and the sheet stays open', async () => {
    const app = await openAccounts();
    await app.user.click(screen.getByRole('button', { name: /مصدر جديد/ }));
    await app.user.type(screen.getByLabelText('اسم المصدر'), 'كاش');
    await app.user.click(screen.getByRole('button', { name: 'إضافة المصدر' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/موجود قبل كده/);
    expect(screen.getByTestId('account-sheet')).toBeInTheDocument();
  });

  it('EDGE: currency is locked once the source has transactions; free while it has none', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('كاش')).getByRole('button', { name: /تعديل/ }));          // has transactions
    await screen.findByTestId('currency-locked');
    expect(screen.getByLabelText('عملة المصدر')).toBeDisabled();
    await app.user.click(screen.getByRole('button', { name: 'إغلاق' }));

    await app.user.click(within(rowOf('ريال سعودي')).getByRole('button', { name: /تعديل/ }));   // no transactions
    await waitFor(() => expect(screen.getByLabelText('عملة المصدر')).toBeEnabled());
    expect(screen.queryByTestId('currency-locked')).not.toBeInTheDocument();
  });

  it('EDGE: editing the opening balance shows a clear warning with the delta and needs an explicit confirmation', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('كاش')).getByRole('button', { name: /تعديل/ }));
    const input = screen.getByLabelText('الرصيد الافتتاحي');
    expect(screen.queryByTestId('opening-warning')).not.toBeInTheDocument();
    await app.user.clear(input); await app.user.type(input, '2000');
    const warn = await screen.findByTestId('opening-warning');
    expect(clean(warn.textContent)).toMatch(/بيغيّر رصيد المصدر الحالي/);
    expect(clean(warn.textContent)).toMatch(/\+500\.00/);                     // 1,500 -> 2,000
    await app.user.click(screen.getByRole('button', { name: 'حفظ التعديل' }));
    expect((await screen.findAllByRole('alert')).some((a) => /أكّد/.test(a.textContent ?? ''))).toBe(true);
    expect(app.backend.state.accounts.find((a) => a.id === FAKE.cash)!.opening).toBe(150000);   // nothing saved yet
    await app.user.click(screen.getByRole('checkbox', { name: /فاهم/ }));
    await app.user.click(screen.getByRole('button', { name: 'حفظ التعديل' }));
    await waitFor(() => expect(app.backend.state.accounts.find((a) => a.id === FAKE.cash)!.opening).toBe(200000));
  });
});

describe('Accounts screen: archive vs delete', () => {
  it('EDGE: a source WITH transactions can only be archived (no delete), and then disappears from the pickers but its history stays', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('كاش')).getByRole('button', { name: /تعديل/ }));
    await screen.findByTestId('delete-blocked');
    expect(screen.queryByRole('button', { name: /حذف نهائي/ })).not.toBeInTheDocument();
    await app.user.click(screen.getByRole('button', { name: /أرشفة المصدر/ }));
    await waitFor(() => expect(screen.queryByTestId('account-sheet')).not.toBeInTheDocument());
    expect(rowNames()).not.toContain('كاش');
    expect(app.backend.state.accounts.some((a) => a.id === FAKE.cash)).toBe(true);
    expect(app.backend.state.txs.some((t) => t.accountId === FAKE.cash)).toBe(true);
    await app.user.click(screen.getByRole('button', { name: /مؤرشفة \(1\)/ }));
    expect(screen.getByTestId('archived-row')).toHaveTextContent('كاش');
    await app.user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
    await screen.findByRole('dialog');
    expect(pickerNames('المصدر').some((t) => t.includes('كاش'))).toBe(false);
  });

  it('EDGE: even if the UI is stale, the delete of a source with transactions is refused with the Arabic message', async () => {
    const app = await openAccounts({ withData: true });
    // a source without transactions at open time...
    await app.user.click(within(rowOf('ريال سعودي')).getByRole('button', { name: /تعديل/ }));
    const del = await screen.findByRole('button', { name: /حذف نهائي/ });
    // ...receives a transaction from another device before the user confirms
    app.backend.state.txs.push({ ...app.backend.state.txs[0]!, id: 'late-tx', accountId: FAKE.sar, deletedAt: null });
    await app.user.click(del);
    await app.user.click(await screen.findByRole('button', { name: 'تأكيد الحذف النهائي' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/عليه معاملات/);
    expect(app.backend.state.accounts.some((a) => a.id === FAKE.sar)).toBe(true);
  });

  it('a source with NO transactions can be deleted permanently (after a confirmation)', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('ريال سعودي')).getByRole('button', { name: /تعديل/ }));
    await app.user.click(await screen.findByRole('button', { name: /حذف نهائي/ }));
    expect(app.backend.state.accounts.some((a) => a.id === FAKE.sar)).toBe(true);        // not yet: needs the confirmation
    await app.user.click(screen.getByRole('button', { name: 'تأكيد الحذف النهائي' }));
    await waitFor(() => expect(rowNames()).not.toContain('ريال سعودي'));
    expect(app.backend.state.accounts.some((a) => a.id === FAKE.sar)).toBe(false);
  });

  it('an archived source can be re-activated', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('فيزا')).getByRole('button', { name: /تعديل/ }));
    await app.user.click(await screen.findByRole('button', { name: /أرشفة المصدر/ }));
    await waitFor(() => expect(rowNames()).not.toContain('فيزا'));
    await app.user.click(screen.getByRole('button', { name: /مؤرشفة/ }));
    await app.user.click(screen.getByRole('button', { name: /تعديل \/ تفعيل/ }));
    await app.user.click(await screen.findByRole('button', { name: /إعادة تفعيل/ }));
    await waitFor(() => expect(rowNames()).toContain('فيزا'));
  });
});

describe('Accounts screen: reorder', () => {
  it('move buttons reorder instantly, persist through ONE call, and the same order shows in the pickers', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('فيزا')).getByRole('button', { name: /لفوق/ }));
    await waitFor(() => expect(rowNames().slice(0, 3)).toEqual(['كاش', 'فيزا', 'محفظة موبايل']));
    await waitFor(() => expect(app.backend.state.calls.filter((c) => c.fn === 'accounts.reorder')).toHaveLength(1));
    await app.user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
    await screen.findByRole('dialog');
    expect(pickerNames('المصدر').slice(0, 3).map((t) => t.match(/^[^\d-]+/)![0].trim())).toEqual(['كاش', 'فيزا', 'محفظة موبايل']);
  });

  it('the first/last rows cannot move out of the list', async () => {
    await openAccounts();
    expect(within(rowOf('كاش')).getByRole('button', { name: /لفوق/ })).toBeDisabled();
    expect(within(rowOf('ريال سعودي')).getByRole('button', { name: /لتحت/ })).toBeDisabled();
  });

  it('a failed save rolls the order back and tells the user', async () => {
    const app = await openAccounts();
    app.backend.state.failNext = new AppError('network');
    await app.user.click(within(rowOf('فيزا')).getByRole('button', { name: /لفوق/ }));
    await waitFor(() => expect(screen.getByText(/الترتيب ماتحفظش/)).toBeInTheDocument());
    await waitFor(() => expect(rowNames().slice(0, 3)).toEqual(['كاش', 'محفظة موبايل', 'فيزا']));
  });

  it('every drag handle is a keyboard-focusable button with an Arabic label', async () => {
    await openAccounts();
    expect(screen.getAllByRole('button', { name: /اسحب لإعادة ترتيب/ })).toHaveLength(5);
  });
});

describe('Reconcile', () => {
  it('books the difference in the SOURCE currency as an adjustment with a note, and the balance becomes the real one', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('فيزا دولار')).getByRole('button', { name: /تسوية رصيد/ }));
    expect(clean(screen.getByTestId('reconcile-sheet').textContent)).toMatch(/113\.00 \$/);   // computed balance, in USD
    await app.user.type(screen.getByLabelText('الرصيد الفعلي'), '110.50');
    expect(clean((await screen.findByTestId('reconcile-delta')).textContent)).toMatch(/مصروف تسوية بقيمة 2\.50 \$/);
    await app.user.type(screen.getByLabelText('ملاحظة التسوية'), 'فرق عمولة بنك');
    await app.user.click(screen.getByRole('button', { name: 'تسجيل التسوية' }));
    await waitFor(() => expect(screen.queryByTestId('reconcile-sheet')).not.toBeInTheDocument());
    const adj = app.backend.state.txs.find((t) => t.note === 'فرق عمولة بنك')!;
    expect(adj).toMatchObject({ kind: 'expense', accountId: FAKE.usd, amountMinor: 250, currencyCode: 'USD' });
    await waitFor(() => expect(clean(rowOf('فيزا دولار').textContent)).toMatch(/110\.50 \$/));
  });

  it('a higher real balance books an income adjustment', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('كاش')).getByRole('button', { name: /تسوية رصيد/ }));
    await app.user.type(screen.getByLabelText('الرصيد الفعلي'), '5000');
    expect(clean((await screen.findByTestId('reconcile-delta')).textContent)).toMatch(/دخل تسوية/);
  });

  it('EDGE: equal balance books nothing; an invalid amount is refused', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('ريال سعودي')).getByRole('button', { name: /تسوية رصيد/ }));
    await app.user.type(screen.getByLabelText('الرصيد الفعلي'), '200');                     // equals the opening balance
    expect(await screen.findByText(/الرصيد مظبوط/)).toBeInTheDocument();
    await app.user.click(screen.getByRole('button', { name: 'تسجيل التسوية' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/مظبوط أصلًا/);
    expect(app.backend.state.calls.some((c) => c.fn === 'reconcile')).toBe(false);
    await app.user.clear(screen.getByLabelText('الرصيد الفعلي')); await app.user.type(screen.getByLabelText('الرصيد الفعلي'), 'abc');
    await app.user.click(screen.getByRole('button', { name: 'تسجيل التسوية' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/رقم/);
  });

  it('a negative real balance is accepted (overdraft)', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('ريال سعودي')).getByRole('button', { name: /تسوية رصيد/ }));
    await app.user.type(screen.getByLabelText('الرصيد الفعلي'), '-50');
    expect(clean((await screen.findByTestId('reconcile-delta')).textContent)).toMatch(/مصروف تسوية بقيمة 250\.00 ر\.س/);
  });
});

describe('Transfer', () => {
  it('opens from a source, pre-selected as the "from"; the same source is NOT offered as the destination', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('فيزا')).getByRole('button', { name: /تحويل/ }));
    await screen.findByRole('dialog');
    expect(screen.getByRole('radio', { name: 'تحويل' })).toHaveAttribute('aria-checked', 'true');
    expect(pickerNames('المصدر').find((t) => t.startsWith('فيزا'))).toBeTruthy();
    expect(screen.getByRole('radio', { name: /^فيزا\b/, checked: true })).toBeInTheDocument();
    expect(pickerNames('المصدر المستلم').some((t) => t.startsWith('فيزا ') && !t.startsWith('فيزا دولار'))).toBe(false);
  });

  it('EDGE: choosing the destination as the current "from" moves the destination elsewhere (never the same source)', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('كاش')).getByRole('button', { name: /تحويل/ }));
    await screen.findByRole('dialog');
    const to = () => screen.getAllByRole('radio', { checked: true }).map((r) => clean(r.textContent));
    const from = within(screen.getByRole('radiogroup', { name: 'المصدر' })).getByRole('radio', { name: /محفظة موبايل/ });
    await app.user.click(from);
    const selected = to();
    expect(selected.filter((t) => t.startsWith('محفظة موبايل'))).toHaveLength(1);       // selected only as "from"
  });

  it('EDGE: a transfer LARGER than the balance shows a warning but is NOT blocked', async () => {
    const app = await openAccounts();
    await app.user.click(within(rowOf('كاش')).getByRole('button', { name: /تحويل/ }));
    await screen.findByRole('dialog');
    expect(screen.queryByTestId('overdraft-warning')).not.toBeInTheDocument();
    for (const k of ['9', '9', '9', '9', '9']) fireEvent.click(screen.getByRole('button', { name: k }));      // 99,999 EGP > balance
    const warn = await screen.findByTestId('overdraft-warning');
    expect(clean(warn.textContent)).toMatch(/المبلغ أكبر من رصيد كاش/);
    expect(clean(warn.textContent)).toMatch(/تقدر تحفظ عادي/);
    await app.user.click(screen.getByRole('button', { name: /حفظ التحويل/ }));
    await waitFor(() => expect(app.backend.state.txs.filter((t) => t.kind === 'transfer').map((t) => t.amountMinor)).toEqual([9999900]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    cleanup();
  });

  it('EDGE: an expense larger than the balance warns too; an amount that fits shows no warning', async () => {
    const app = await renderApp({ withData: true });
    await app.user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: '5' }));
    expect(screen.queryByTestId('overdraft-warning')).not.toBeInTheDocument();
    for (const k of ['0', '0', '0', '0', '0', '0']) fireEvent.click(screen.getByRole('button', { name: k }));
    expect(await screen.findByTestId('overdraft-warning')).toBeInTheDocument();
  });
});

describe('Currencies & rates', () => {
  async function openCurrencies(o: Parameters<typeof renderApp>[0] = { withData: true }) {
    const app = await openAccounts(o);
    await app.user.click(screen.getByRole('button', { name: /العملات والأسعار/ }));
    await screen.findByTestId('currencies-sheet');
    return app;
  }

  it('shows each rate with its last-update date and source', async () => {
    await openCurrencies();
    expect(clean(screen.getByTestId('rate-value-USD').textContent)).toMatch(/50(\.00)? EGP/);
    expect(screen.getByTestId('rate-date-USD').textContent).toMatch(/آخر تحديث: 2026-11-28 \(تلقائي\)/);
    expect(screen.getByTestId('rate-date-EUR').textContent).toMatch(/ادخل السعر يدويًا/);       // no rate known: stated, not guessed
  });

  it('a manual rate is saved and shows as "يدوي" with its date', async () => {
    const app = await openCurrencies();
    await app.user.type(screen.getByLabelText('سعر EUR'), '55.5');
    await app.user.click(screen.getByRole('button', { name: 'حفظ سعر EUR' }));
    await waitFor(() => expect(clean(screen.getByTestId('rate-value-EUR').textContent)).toMatch(/55\.5/));
    expect(screen.getByTestId('rate-date-EUR').textContent).toMatch(/\(يدوي\)/);
    expect(app.backend.state.rates.find((r) => r.from === 'EUR')).toMatchObject({ rate: '55.5', to: 'EGP' });
  });

  it('the auto-update button calls the provider (forced) for the enabled foreign currencies and reloads the rates', async () => {
    const calls: unknown[][] = [];
    const app = await renderApp({ withData: true, refreshRates: async (...a) => { calls.push(a); return {}; } });
    await app.user.click(screen.getByRole('button', { name: /المصادر/ }));
    await screen.findAllByTestId('account-row');
    calls.length = 0;
    await app.user.click(screen.getByRole('button', { name: /العملات والأسعار/ }));
    await app.user.click(await screen.findByRole('button', { name: /تحديث تلقائي/ }));
    await waitFor(() => expect(calls).toHaveLength(1));
    const [ccys, base, opts] = calls[0] as [string[], string, { force: boolean }];
    expect(base).toBe('EGP'); expect(ccys).toContain('USD'); expect(ccys).not.toContain('EGP'); expect(opts).toEqual({ force: true });
    expect(screen.getByRole('link', { name: /Exchange Rate API/ })).toBeInTheDocument();       // required attribution
  });

  it('a failing auto-update shows the error and keeps the stored rates', async () => {
    const app = await renderApp({ withData: true, refreshRates: async () => { throw new AppError('rate_provider_failed'); } });
    await app.user.click(screen.getByRole('button', { name: /المصادر/ }));
    await app.user.click(await screen.findByRole('button', { name: /العملات والأسعار/ }));
    await app.user.click(await screen.findByRole('button', { name: /تحديث تلقائي/ }));
    expect((await screen.findByRole('alert')).textContent).not.toBe('');
    expect(clean(screen.getByTestId('rate-value-USD').textContent)).toMatch(/50/);
  });

  it('EDGE: the base currency is locked once there are transactions; free before the first one', async () => {
    await openCurrencies({ withData: true });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'عملة الأساس' })).toBeDisabled());
    expect(screen.getByTestId('base-note').textContent).toMatch(/مقفولة/);
    cleanup();
    await openCurrencies({ withData: false });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'عملة الأساس' })).toBeEnabled());
  });

  it('with no transactions the base currency can be changed', async () => {
    const app = await openCurrencies({ withData: false });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'عملة الأساس' })).toBeEnabled());
    await app.user.click(screen.getByRole('checkbox', { name: 'تفعيل يورو' }));
    await app.user.selectOptions(screen.getByRole('combobox', { name: 'عملة الأساس' }), 'USD');
    await waitFor(() => expect(app.backend.state.base).toBe('USD'));
  });

  it('a currency in use by a source cannot be turned off (checkbox locked); an unused one can be toggled', async () => {
    const app = await openCurrencies();
    expect(screen.getByRole('checkbox', { name: 'تفعيل جنيه مصري' })).toBeDisabled();            // base
    expect(screen.getByRole('checkbox', { name: 'تفعيل دولار أمريكي' })).toBeDisabled();           // used by an account
    await app.user.click(screen.getByRole('checkbox', { name: 'تفعيل جنيه إسترليني' }));
    await waitFor(() => expect(app.backend.state.enabled).not.toContain('GBP'));
    await app.user.click(screen.getByRole('checkbox', { name: 'تفعيل جنيه إسترليني' }));
    await waitFor(() => expect(app.backend.state.enabled).toContain('GBP'));
  });

  it('a currency turned on in settings is offered when adding a source', async () => {
    const app = await openCurrencies();
    await app.user.click(screen.getByRole('checkbox', { name: 'تفعيل ليرة تركية' }));
    await waitFor(() => expect(app.backend.state.enabled).toContain('TRY'));
    await app.user.click(screen.getByRole('button', { name: 'إغلاق' }));
    await app.user.click(screen.getByRole('button', { name: /مصدر جديد/ }));
    expect(within(screen.getByLabelText('عملة المصدر')).getByRole('option', { name: /ليرة تركية/ })).toBeInTheDocument();
  });
});

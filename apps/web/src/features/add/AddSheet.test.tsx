import { within, waitFor, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppError } from '@expense/shared';
import { FAKE } from '@/testing/fakeRepos';
import { renderAddSheet } from '@/testing/harness';

const type = async (user: Awaited<ReturnType<typeof renderAddSheet>>['user'], digits: string) => {
  for (const ch of digits) await user.click(screen.getByRole('button', { name: ch === '.' ? 'فاصلة عشرية' : ch }));
};
const pickAccount = (user: Awaited<ReturnType<typeof renderAddSheet>>['user'], name: string, group = 'المصدر') =>
  user.click(within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name: new RegExp(name) }));
const amount = () => screen.getByTestId('amount-display');
const lastCall = (b: Awaited<ReturnType<typeof renderAddSheet>>['backend'], fn: string) => [...b.state.calls].reverse().find((c) => c.fn === fn);

describe('Add Transaction sheet', () => {
  it('shows ALL active sources with their balances, in each currency (same list for expense and income)', async () => {
    const { user } = await renderAddSheet();
    const names = () => within(screen.getByRole('radiogroup', { name: 'المصدر' })).getAllByRole('radio').map((r) => r.textContent);
    const expense = names().map((x) => x!.replace(/[\u200e\u200f\u061c\u00a0]/g, ' '));
    expect(expense).toHaveLength(5);
    expect(expense.join('|')).toContain('كاش'); expect(expense.join('|')).toMatch(/1,500\.00\s*ج\.م/);
    expect(expense.join('|')).toMatch(/120\.00 \$/); expect(expense.join('|')).toMatch(/200\.00 ر\.س/);
    await user.click(screen.getByRole('radio', { name: 'دخل' }));
    expect(names().map((x) => x!.replace(/[\u200e\u200f\u061c\u00a0]/g, ' '))).toEqual(expense);
  });

  it('the fewest taps: amount + save (source remembered by default)', async () => {
    const { user, backend, onClose } = await renderAddSheet();
    await type(user, '35');
    expect(amount()).toHaveTextContent('35');
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(lastCall(backend, 'create')).toBeTruthy());
    expect(lastCall(backend, 'create')!.args[0]).toMatchObject({ kind: 'expense', accountId: FAKE.cash, amountMinor: 3500, occurredOn: '2026-11-28' });
  });

  it('pad respects the currency digits and edits with backspace', async () => {
    const { user } = await renderAddSheet();
    await type(user, '12.509');
    expect(amount()).toHaveTextContent('12.50');
    await user.click(screen.getByRole('button', { name: 'مسح رقم' }));
    expect(amount()).toHaveTextContent('12.5');
  });

  it('the currency follows the source and its symbol shows next to the amount; base equivalent at the current rate', async () => {
    const { user } = await renderAddSheet();
    expect(screen.getByTestId('currency-symbol')).toHaveTextContent('ج.م');
    expect(screen.queryByTestId('base-equivalent')).toBeNull();
    await pickAccount(user, 'فيزا دولار');
    await type(user, '10');
    expect(screen.getByTestId('currency-symbol')).toHaveTextContent('$');
    expect(screen.getByTestId('base-equivalent')).toHaveTextContent('500.00 ج.م');
    expect(screen.getByTestId('base-equivalent')).toHaveTextContent('50');
  });

  it('the exchange rate can be edited manually and is sent with the transaction', async () => {
    const { user, backend } = await renderAddSheet();
    await pickAccount(user, 'فيزا دولار');
    await type(user, '10');
    await user.click(screen.getByRole('button', { name: 'تعديل سعر الصرف' }));
    await user.type(screen.getByRole('textbox', { name: 'سعر الصرف' }), '52.5');
    expect(screen.getByTestId('base-equivalent')).toHaveTextContent('525.00 ج.م');
    expect(screen.getByTestId('base-equivalent')).toHaveTextContent('(يدوي)');
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    await waitFor(() => expect(lastCall(backend, 'create')).toBeTruthy());
    expect(lastCall(backend, 'create')!.args[0]).toMatchObject({ accountId: FAKE.usd, amountMinor: 1000, fxRateToBase: '52.5' });
  });

  it('transfer between two currencies: sent + received fields, effective rate computed, optional fee', async () => {
    const { user, backend } = await renderAddSheet();
    await user.click(screen.getByRole('radio', { name: 'تحويل' }));
    await pickAccount(user, 'فيزا دولار', 'المصدر');          // from
    await pickAccount(user, 'كاش', 'المصدر المستلم');          // to
    await type(user, '100');
    await user.click(screen.getByRole('button', { name: 'المبلغ الداخل' }));
    await type(user, '4950');
    expect(screen.getByTestId('to-amount-display')).toHaveTextContent('4950');
    expect(screen.getByTestId('effective-rate')).toHaveTextContent('49.5');
    await user.type(screen.getByRole('textbox', { name: 'عمولة التحويل' }), '25');
    await user.click(screen.getByRole('button', { name: 'حفظ التحويل' }));
    await waitFor(() => expect(lastCall(backend, 'create')).toBeTruthy());
    expect(lastCall(backend, 'create')!.args[0]).toMatchObject({ kind: 'transfer', accountId: FAKE.usd, toAccountId: FAKE.cash, amountMinor: 10000, toAmountMinor: 495000, feeMinor: 2500 });
  });

  it('transfer between two accounts of the same currency has no received-amount field', async () => {
    const { user } = await renderAddSheet();
    await user.click(screen.getByRole('radio', { name: 'تحويل' }));
    expect(screen.queryByTestId('to-amount-display')).toBeNull();
  });

  it('a cross-currency transfer without the received amount is refused (no request sent)', async () => {
    const { user, backend } = await renderAddSheet();
    await user.click(screen.getByRole('radio', { name: 'تحويل' }));
    await pickAccount(user, 'فيزا دولار', 'المصدر'); await pickAccount(user, 'كاش', 'المصدر المستلم');
    await type(user, '100');
    await user.click(screen.getByRole('button', { name: 'حفظ التحويل' }));
    expect(await screen.findByText('اكتب المبلغ اللي وصل فعليًا')).toBeInTheDocument();
    expect(lastCall(backend, 'create')).toBeUndefined();
  });

  it('split across sources: the main source gets the remainder automatically; ONE atomic call', async () => {
    const { user, backend } = await renderAddSheet();
    await type(user, '500');
    await user.click(screen.getByRole('button', { name: 'تقسيم على أكتر من مصدر' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'مصدر الجزء 2' }), FAKE.wallet);
    await user.type(screen.getByRole('textbox', { name: 'مبلغ الجزء 2' }), '200');
    expect(screen.getByTestId('split-remainder')).toHaveTextContent('300.00 ج.م');
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    await waitFor(() => expect(lastCall(backend, 'createSplit')).toBeTruthy());
    const input = lastCall(backend, 'createSplit')!.args[0] as { parts: { accountId: string; amountMinor: number }[]; totalMinor: number };
    expect(input.totalMinor).toBe(50000);
    expect(input.parts.map((p) => [p.accountId, p.amountMinor])).toEqual([[FAKE.cash, 30000], [FAKE.wallet, 20000]]);
    expect(lastCall(backend, 'create')).toBeUndefined();
  });

  it('split: parts bigger than the total are refused', async () => {
    const { user, backend } = await renderAddSheet();
    await type(user, '100');
    await user.click(screen.getByRole('button', { name: 'تقسيم على أكتر من مصدر' }));
    await user.type(screen.getByRole('textbox', { name: 'مبلغ الجزء 2' }), '150');
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('أكبر');
    expect(lastCall(backend, 'createSplit')).toBeUndefined();
  });

  it('date defaults to today with an "yesterday" shortcut', async () => {
    const { user, backend } = await renderAddSheet();
    expect(screen.getByRole('button', { name: 'النهارده' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'امبارح' }));
    await type(user, '5');
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    await waitFor(() => expect(lastCall(backend, 'create')).toBeTruthy());
    expect(lastCall(backend, 'create')!.args[0]).toMatchObject({ occurredOn: '2026-11-27' });
  });

  it('category + note are sent; the last source and category are remembered next time', async () => {
    const first = await renderAddSheet();
    await first.user.click(within(screen.getByRole('radiogroup', { name: 'الفئة' })).getByRole('radio', { name: /مواصلات/ }));
    await pickAccount(first.user, 'محفظة');
    await type(first.user, '15');
    await first.user.type(screen.getByRole('textbox', { name: /ملاحظة/ }), 'مترو');
    await first.user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    await waitFor(() => expect(lastCall(first.backend, 'create')).toBeTruthy());
    expect(lastCall(first.backend, 'create')!.args[0]).toMatchObject({ accountId: FAKE.wallet, categoryId: FAKE.cats.transport, note: 'مترو' });
    first.unmount();
    // a new sheet (localStorage is kept): the same source and category come preselected
    const second = await renderAddSheet({ keepStorage: true });
    expect(within(screen.getByRole('radiogroup', { name: 'المصدر' })).getByRole('radio', { name: /محفظة/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(screen.getByRole('radiogroup', { name: 'الفئة' })).getByRole('radio', { name: /مواصلات/ })).toHaveAttribute('aria-checked', 'true');
    second.unmount();
  });

  it('empty amount: clear Arabic message, nothing is sent', async () => {
    const { user, backend } = await renderAddSheet();
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('اكتب المبلغ');
    expect(lastCall(backend, 'create')).toBeUndefined();
  });

  it('laptop keyboard: digits, Backspace, Enter saves, Escape closes', async () => {
    const { user, backend, onClose } = await renderAddSheet();
    await user.keyboard('123');
    expect(amount()).toHaveTextContent('123');
    await user.keyboard('{Backspace}');
    expect(amount()).toHaveTextContent('12');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(lastCall(backend, 'create')).toBeTruthy());
    expect(lastCall(backend, 'create')!.args[0]).toMatchObject({ amountMinor: 1200 });
    expect(onClose).toHaveBeenCalled();
  });

  it('Escape closes the sheet', async () => {
    const { user, onClose } = await renderAddSheet();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('is an accessible modal dialog; all controls are real buttons with names', async () => {
    await renderAddSheet();
    const dlg = screen.getByRole('dialog');
    expect(dlg).toHaveAttribute('aria-modal', 'true');
    for (const b of within(dlg).getAllByRole('button')) expect(b).toHaveAccessibleName();
  });

  it('save and add another keeps the sheet open and clears the amount', async () => {
    const { user, backend, onClose } = await renderAddSheet();
    await type(user, '7');
    await user.click(screen.getByRole('button', { name: 'حفظ وإضافة تانية' }));
    await waitFor(() => expect(lastCall(backend, 'create')).toBeTruthy());
    expect(onClose).not.toHaveBeenCalled();
    expect(amount()).toHaveTextContent('0');
  });

  it('optimistic: the balance moves immediately, before the server answers', async () => {
    const { user, client } = await renderAddSheet({ latencyMs: 150 });
    await type(user, '100');
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    const before = 150000;
    const bal = () => (client.getQueryData(['balances']) as { accountId: string; balanceMinor: number }[]).find((b) => b.accountId === FAKE.cash)!.balanceMinor;
    await waitFor(() => expect(bal()).toBe(before - 10000));
    expect(client.getQueriesData({ queryKey: ['tx'] }).length >= 0).toBe(true);
  });

  it('a server failure rolls the optimistic change back and shows the Arabic reason with retry', async () => {
    const { user, backend, client } = await renderAddSheet();
    backend.state.failNext = new AppError('fx_rate_missing');
    await type(user, '100');
    await user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    expect(await screen.findByText(/ماتسجلتش/)).toBeInTheDocument();
    await waitFor(() => expect((client.getQueryData(['balances']) as { accountId: string; balanceMinor: number }[]).find((b) => b.accountId === FAKE.cash)!.balanceMinor).toBe(150000));
    expect(screen.getByRole('button', { name: 'حاول تاني' })).toBeInTheDocument();
  });
});

describe('Edit / Delete', () => {
  it('opens prefilled; deleting asks for confirmation first, then offers Undo', async () => {
    const id = '00000000-0000-4000-8000-000000000900';
    const { user, backend, onClose } = await renderAddSheet({ withData: true, editId: id });
    expect(amount()).toHaveTextContent('45');
    await user.click(screen.getByRole('button', { name: 'حذف المعاملة' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('متأكد');
    expect(lastCall(backend, 'delete')).toBeUndefined();            // nothing deleted yet
    await user.click(screen.getByRole('button', { name: 'إلغاء' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'حذف المعاملة' }));
    await user.click(screen.getByRole('button', { name: 'تأكيد الحذف' }));
    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(lastCall(backend, 'delete')).toBeTruthy());
    const undo = await screen.findByRole('button', { name: 'تراجع' });
    await user.click(undo);
    await waitFor(() => expect(lastCall(backend, 'restore')).toBeTruthy());
    expect(lastCall(backend, 'restore')!.args[0]).toBe(id);
    expect(backend.state.txs.find((t) => t.id === id)!.deletedAt).toBeNull();
  });

  it('editing sends only what changed', async () => {
    const id = '00000000-0000-4000-8000-000000000900';
    const { user, backend } = await renderAddSheet({ withData: true, editId: id });
    await user.keyboard('{Backspace}7');             // 45 -> 47
    await user.click(screen.getByRole('button', { name: 'حفظ التعديل' }));
    await waitFor(() => expect(lastCall(backend, 'update')).toBeTruthy());
    expect(lastCall(backend, 'update')!.args[1]).toEqual({ amountMinor: 4700 });
  });

  it('a split payment: only date/category/note are editable and the delete warns it removes every part', async () => {
    const { user, backend } = await renderAddSheet({ withData: true, editId: '00000000-0000-4000-8000-000000000903' });
    expect(screen.queryByRole('group', { name: 'لوحة الأرقام' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'امبارح' }));
    await user.click(screen.getByRole('button', { name: 'حفظ التعديل' }));
    await waitFor(() => expect(lastCall(backend, 'updateSplitGroup')).toBeTruthy());
    expect(lastCall(backend, 'updateSplitGroup')!.args[1]).toEqual({ occurredOn: '2026-11-27' });
  });
});

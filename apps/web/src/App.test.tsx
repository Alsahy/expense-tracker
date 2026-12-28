import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@expense/shared';
import { App } from './App';
import { AuthScreen } from './features/AuthScreen';
import { createFakeBackend, type FakeOptions } from './testing/fakeRepos';
import { AppProviders, makeClient } from './testing/harness';
import { createAuthService } from './api/auth';
import { createMockAuth } from './api/testing/mockSupabase';

async function setup(o: FakeOptions = { withData: true }, tweak?: (b: ReturnType<typeof createFakeBackend>) => void) {
  localStorage.clear();
  const backend = createFakeBackend(o); tweak?.(backend);
  const user = userEvent.setup();
  const utils = render(<AppProviders backend={backend} client={makeClient()}><App /></AppProviders>);
  return { ...utils, backend, user };
}
const clean = (s: string | null) => (s ?? '').replace(/[‎‏؜ ]/g, ' ').replace(/\s+/g, ' ');

describe('Home (today)', () => {
  it('shows a loading state, then today summary, all balances (each in its own currency) and the total with a per-currency breakdown', async () => {
    await setup();
    expect(screen.getAllByRole('status').some((e) => e.getAttribute('aria-busy') === 'true')).toBe(true);
    expect(await screen.findAllByTestId('tx-row')).toHaveLength(4);          // 3 entries + 1 split payment shown as one
    const cards = screen.getAllByTestId('balance-card').map((c) => clean(c.textContent));
    expect(cards).toHaveLength(5);
    expect(cards.join('|')).toMatch(/كاش\s*1,135\.00 ج\.م/); expect(cards.join('|')).toMatch(/فيزا دولار\s*113\.00 \$/); expect(cards.join('|')).toMatch(/ريال سعودي\s*200\.00 ر\.س/);
    const summary = clean(document.body.textContent);
    expect(summary).toMatch(/دخل النهارده\s*500\.00 ج\.م/); expect(summary).toMatch(/مصروف النهارده\s*560\.00 ج\.م/);
    expect(clean(screen.getByTestId('total-base').textContent)).toMatch(/17,957\.17/);
    expect(screen.queryByTestId('total-breakdown')).toBeNull();
  });

  it('the total can be expanded to show every currency with its rate', async () => {
    const { user } = await setup(); await screen.findAllByTestId('tx-row');
    await user.click(screen.getByRole('button', { name: /تفصيل بكل عملة/ }));
    const rows = within(screen.getByTestId('total-breakdown')).getAllByRole('listitem').map((r) => clean(r.textContent));
    expect(rows).toHaveLength(3);
    const usd = rows.find((r) => /113\.00 \$/.test(r))!;
    expect(usd).toMatch(/× 50/); expect(usd).toMatch(/5,650\.00/);
  });

  it('empty state when nothing was recorded today, with a call to action', async () => {
    const { user } = await setup({ withData: false });
    expect(await screen.findByText('مفيش معاملات النهارده')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'إضافة معاملة' })[0]!);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('error state with Arabic message and retry', async () => {
    const { backend, user } = await setup({ withData: true }, (b) => {
      const real = b.services.repos.transactions.list; let fail = true;
      (b.services.repos.transactions as { list: unknown }).list = async (...a: unknown[]) => { if (fail) { fail = false; throw new AppError('network'); } return (real as (...x: unknown[]) => unknown)(...a); };
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('الإنترنت');
    await user.click(within(alert).getByRole('button', { name: 'حاول تاني' }));
    expect(await screen.findAllByTestId('tx-row')).toHaveLength(4);
    void backend;
  });

  it('the floating + opens the add sheet; tapping a transaction opens it for editing', async () => {
    const { user } = await setup(); const rows = await screen.findAllByTestId('tx-row');
    await user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
    expect(await screen.findByRole('dialog', { name: 'إضافة معاملة' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(rows[0]!);
    expect(await screen.findByRole('dialog', { name: 'تعديل المعاملة' })).toBeInTheDocument();
  });

  it('laptop: pressing N opens the add sheet', async () => {
    const { user } = await setup(); await screen.findAllByTestId('tx-row');
    await user.keyboard('n');
    expect(await screen.findByRole('dialog', { name: 'إضافة معاملة' })).toBeInTheDocument();
  });

  it('optimistic: a new expense appears in the list and in today\'s total instantly, marked as saving', async () => {
    const { user, backend } = await setup({ withData: true, latencyMs: 200 }); await screen.findAllByTestId('tx-row', undefined, { timeout: 3000 });
    await user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
    await user.keyboard('100{Enter}');
    expect(await screen.findByText('جاري الحفظ…')).toBeInTheDocument();
    expect(clean(document.body.textContent)).toMatch(/مصروف النهارده\s*660\.00 ج\.م/);
    await waitFor(() => expect(screen.queryByText('جاري الحفظ…')).toBeNull(), { timeout: 3000 });
    expect(backend.state.txs.filter((t) => t.kind === 'expense' && t.amountMinor === 10000)).toHaveLength(1);
  });
});

describe('History', () => {
  it('browse days in the calendar, filter by account / category, search notes across all days', async () => {
    const { user } = await setup(); await screen.findAllByTestId('tx-row');
    await user.click(screen.getByRole('button', { name: 'السجل' }));
    expect(await screen.findByRole('grid')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'عرض الشهر كله' }));
    await waitFor(() => expect(screen.getAllByTestId('tx-row').length).toBe(6));          // 4 today + 1 yesterday + 1 on the 25th
    await user.selectOptions(screen.getByRole('combobox', { name: 'فلترة بالمصدر' }), 'فيزا دولار');
    await waitFor(() => expect(screen.getAllByTestId('tx-row')).toHaveLength(1));
    await user.selectOptions(screen.getByRole('combobox', { name: 'فلترة بالمصدر' }), '');
    await user.selectOptions(screen.getByRole('combobox', { name: 'فلترة بالفئة' }), 'فواتير واشتراكات');
    await waitFor(() => expect(screen.getAllByTestId('tx-row')).toHaveLength(1));
    await user.selectOptions(screen.getByRole('combobox', { name: 'فلترة بالفئة' }), '');
    await user.type(screen.getByRole('searchbox', { name: 'بحث في الملاحظات' }), 'سوبر');
    await waitFor(() => expect(screen.getAllByTestId('tx-row')).toHaveLength(1));         // the split payment is ONE entry
    expect(screen.queryByRole('grid')).toBeNull();                                         // search spans all days
  });

  it('empty search result and empty day show helpful messages', async () => {
    const { user } = await setup(); await screen.findAllByTestId('tx-row');
    await user.click(screen.getByRole('button', { name: 'السجل' }));
    await user.type(await screen.findByRole('searchbox', { name: 'بحث في الملاحظات' }), 'مفيش حاجة كده');
    expect(await screen.findByText('مفيش نتايج للبحث ده')).toBeInTheDocument();
  });

  it('selecting a day with no transactions shows an empty state', async () => {
    const { user } = await setup(); await screen.findAllByTestId('tx-row');
    await user.click(screen.getByRole('button', { name: 'السجل' }));
    await user.click(await screen.findByRole('gridcell', { name: '10 نوفمبر' }).catch(() => screen.getAllByRole('gridcell').find((c) => c.textContent === '10')!));
    expect(await screen.findByText(/مفيش معاملات في/)).toBeInTheDocument();
  });
});

describe('Auth screen', () => {
  it('e-mail code flow, then Arabic errors for a wrong code', async () => {
    const m = createMockAuth({ verifyOtp: { data: { session: null, user: null }, error: { code: 'otp_expired', message: 'x' } } });
    const user = userEvent.setup();
    render(<AuthScreen auth={createAuthService(m.client)} />);
    await user.type(screen.getByLabelText('الإيميل'), 'me@example.com');
    await user.click(screen.getByRole('button', { name: 'ابعتلي الكود' }));
    expect(await screen.findByText(/كود من 6 أرقام/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/الكود/), '123456');
    await user.click(screen.getByRole('button', { name: 'تأكيد الكود' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/الكود/);
    expect(m.calls.map((c) => c.fn)).toEqual(['signInWithOtp', 'verifyOtp']);
  });
  it('password sign-in shows the validation / credential errors in Arabic', async () => {
    const m = createMockAuth({ signInWithPassword: { data: { session: null, user: null }, error: { code: 'invalid_credentials', message: 'x', status: 400 } } });
    const user = userEvent.setup(); const spy = vi.spyOn(m, 'calls', 'get');
    render(<AuthScreen auth={createAuthService(m.client)} />);
    await user.click(screen.getByRole('tab', { name: 'كلمة سر' }));
    await user.type(screen.getByLabelText('الإيميل'), 'bad'); await user.type(screen.getByLabelText('كلمة السر'), 'secret12');
    await user.click(screen.getByRole('button', { name: 'دخول' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('الإيميل غير صحيح');
    await user.clear(screen.getByLabelText('الإيميل')); await user.type(screen.getByLabelText('الإيميل'), 'me@example.com');
    await user.click(screen.getByRole('button', { name: 'دخول' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/الإيميل أو كلمة السر/);
    spy.mockRestore();
  });
});

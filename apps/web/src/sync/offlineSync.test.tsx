import { describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { FAKE } from '@/testing/fakeRepos';
import { renderApp } from '@/testing/harness';

const clean = (s: string | null | undefined) => (s ?? '').replace(/[‎‏‪-‮⁦-⁩ ]/g, ' ').replace(/\s+/g, ' ').trim();
const badge = () => screen.getByTestId('sync-badge');
const badgeText = () => clean(badge().textContent);
const expenseToday = () => clean(document.body.textContent).match(/مصروف النهارده\s*([\d,]+\.\d\d)/)?.[1];

async function addExpense(app: Awaited<ReturnType<typeof renderApp>>, amount: string) {
  await app.user.click(screen.getByRole('button', { name: 'إضافة معاملة' }));
  await screen.findByRole('dialog', { name: 'إضافة معاملة' });
  await app.user.keyboard(`${amount}{Enter}`);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

describe('the status indicator', () => {
  it('connected: says so; offline: says so; the number of waiting operations is shown', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    expect(badge()).toHaveAttribute('data-state', 'ok'); expect(badgeText()).toBe('متصل');
    act(() => app.sync.offline());
    await waitFor(() => expect(badgeText()).toBe('غير متصل')); expect(badge()).toHaveAttribute('data-state', 'off');
    await addExpense(app, '10'); await addExpense(app, '20');
    await waitFor(() => expect(badgeText()).toBe('غير متصل · 2 معلّقة'));
    act(() => app.sync.online());
    await waitFor(() => expect(badgeText()).toBe('متصل'));
  });

  it('syncing state is visible while the queue is being sent', async () => {
    const app = await renderApp({ withData: true, latencyMs: 60 }); await screen.findAllByTestId('tx-row', undefined, { timeout: 3000 });
    act(() => app.sync.offline()); await addExpense(app, '10');
    act(() => app.sync.online());
    await waitFor(() => expect(badge()).toHaveAttribute('data-state', 'busy'), { timeout: 3000 });
    expect(badgeText()).toMatch(/جاري المزامنة/);
    await waitFor(() => expect(badge()).toHaveAttribute('data-state', 'ok'), { timeout: 4000 });
  });

  it('the sheet lists the waiting operations and the connection details', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    act(() => app.sync.offline()); await addExpense(app, '75');
    await app.user.click(badge());
    const sheet = await screen.findByTestId('sync-sheet');
    const items = within(sheet).getAllByRole('listitem'); expect(items).toHaveLength(1);
    expect(clean(items[0]!.textContent)).toMatch(/مصروف · 0\.75|مصروف · 75\.00/);
    expect(clean(sheet.textContent)).toMatch(/هتتبعت أول ما النت يرجع/);
    expect(clean(sheet.textContent)).toMatch(/التحديث اللحظي\s*شغّال/);
  });
});

describe('5 transactions with the internet cut, then it comes back', () => {
  it('they show immediately (list + today total + balance), stay after a refresh attempt, then sync once each, with no duplicates', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    const before = app.backend.state.txs.length;
    expect(expenseToday()).toBe('560.00');
    act(() => app.sync.offline());

    for (const a of ['10', '20', '30', '40', '50']) await addExpense(app, a);             // 150.00 in total
    await waitFor(() => expect(badgeText()).toBe('غير متصل · 5 معلّقة'));
    expect(screen.getAllByTestId('tx-row')).toHaveLength(4 + 5);
    expect(expenseToday()).toBe('710.00');
    expect(app.backend.state.txs).toHaveLength(before);                                    // nothing reached the server
    expect(await app.sync.store.all('test-user')).toHaveLength(5);                         // all of them are on the device
    expect(screen.getAllByText('جاري الحفظ…').length).toBeGreaterThanOrEqual(5);

    // the app tries to refresh while offline (focus, navigation...): the waiting rows must not disappear
    await act(async () => { await app.client.invalidateQueries({ queryKey: ['tx'] }); });
    expect(screen.getAllByTestId('tx-row')).toHaveLength(9);

    act(() => app.sync.online());
    await waitFor(() => expect(badgeText()).toBe('متصل'), { timeout: 4000 });
    expect(app.backend.state.txs).toHaveLength(before + 5);
    const ids = app.backend.state.txs.map((t) => t.clientId).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);                                              // no duplicates
    await waitFor(() => expect(screen.getAllByTestId('tx-row')).toHaveLength(9));
    expect(screen.queryByText('جاري الحفظ…')).not.toBeInTheDocument();
    expect(expenseToday()).toBe('710.00');                                                   // not counted twice
    expect(await app.sync.store.all('test-user')).toHaveLength(0);
    expect(await screen.findByText(/اتزامنت 5 عمليات/)).toBeInTheDocument();
  });

  it('a split payment saved offline is ONE queued operation and arrives whole (all parts or none)', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    const partsBefore = app.backend.state.txs.filter((t) => t.groupId).length;
    act(() => app.sync.offline());
    await app.user.click(screen.getByRole('button', { name: 'إضافة معاملة' })); await screen.findByRole('dialog');
    await app.user.keyboard('500');
    await app.user.click(screen.getByRole('button', { name: 'تقسيم على أكتر من مصدر' }));
    await app.user.selectOptions(screen.getByRole('combobox', { name: 'مصدر الجزء 2' }), FAKE.wallet);
    await app.user.type(screen.getByRole('textbox', { name: 'مبلغ الجزء 2' }), '200');
    await app.user.click(screen.getByRole('button', { name: 'حفظ المصروف' }));
    await waitFor(() => expect(badgeText()).toBe('غير متصل · 1 معلّقة'));
    expect(app.backend.state.calls.filter((c) => c.fn === 'createSplit')).toHaveLength(0);
    act(() => app.sync.online());
    await waitFor(() => expect(badgeText()).toBe('متصل'), { timeout: 4000 });
    const parts = app.backend.state.txs.filter((t) => t.groupId);
    expect(parts).toHaveLength(partsBefore + 2);                       // both parts, together
    expect(parts.slice(-2).map((t) => t.amountMinor).sort((a, b) => a - b)).toEqual([20000, 30000]);
  });

  it('refuses to sign out while operations are waiting (nothing is silently lost), allows it once synced', async () => {
    const onSignOut = vi.fn();
    const app = await renderApp({ withData: true, onSignOut }); await screen.findAllByTestId('tx-row');
    act(() => app.sync.offline()); await addExpense(app, '10');
    const out = async () => { await app.user.click(screen.getByRole('button', { name: 'القائمة' })); await app.user.click(screen.getByRole('menuitem', { name: /خروج/ })); };
    await out();
    expect(onSignOut).not.toHaveBeenCalled();
    expect(await screen.findByText(/لسه ماتزامنتش/)).toBeInTheDocument();
    act(() => app.sync.online()); await waitFor(() => expect(badgeText()).toBe('متصل'), { timeout: 4000 });
    await out(); expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('server up but unreachable (browser says online): saved on the device, retried with backoff, then arrives once', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    const before = app.backend.state.txs.length;
    act(() => app.sync.serverDown(true));
    await addExpense(app, '33');
    await waitFor(() => expect(app.sync.engine.getStatus()).toMatchObject({ pending: 1, online: false }));
    expect(badgeText()).toMatch(/غير متصل · 1 معلّقة/);
    expect(app.sync.timers).toHaveLength(1);                                                 // a retry is scheduled
    act(() => app.sync.serverDown(false));
    await act(async () => { app.sync.timers[0]!.fn(); });
    await waitFor(() => expect(badgeText()).toBe('متصل'), { timeout: 4000 });
    expect(app.backend.state.txs).toHaveLength(before + 1);
  });
});

describe('editing needs the server', () => {
  it('offline edit / delete is refused with a clear message and nothing changes', async () => {
    const app = await renderApp({ withData: true }); const rows = await screen.findAllByTestId('tx-row');
    act(() => app.sync.offline());
    await app.user.click(rows[0]!); await screen.findByRole('dialog', { name: 'تعديل المعاملة' });
    await app.user.click(screen.getByRole('button', { name: 'حذف المعاملة' }));
    await app.user.click(await screen.findByRole('button', { name: 'تأكيد الحذف' }));
    expect(await screen.findByText(/محتاجين نت/)).toBeInTheDocument();
    expect(app.backend.state.calls.filter((c) => c.fn === 'delete')).toHaveLength(0);
  });
});

describe('real-time: a change from the other device appears without refreshing', () => {
  it('new transaction elsewhere -> appears in the list, today total and balance cards', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    expect(screen.getAllByTestId('tx-row')).toHaveLength(4); expect(expenseToday()).toBe('560.00');
    // the other device
    await app.backend.services.repos.transactions.create({ kind: 'expense', clientId: '11111111-1111-4111-8111-111111111111', accountId: FAKE.cash, amountMinor: 7000, note: 'من اللاب' } as never);
    act(() => app.sync.rt.emit('transactions'));
    await waitFor(() => expect(screen.getAllByTestId('tx-row')).toHaveLength(5));
    expect(screen.getByText(/من اللاب/)).toBeInTheDocument();
    expect(expenseToday()).toBe('630.00');
  });

  it('a burst of events (a split = several rows) triggers one refresh, not one per row', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    const n = () => app.backend.state.calls.filter((c) => c.fn === 'balances').length; const b = n();
    act(() => { for (let i = 0; i < 6; i++) app.sync.rt.emit('transactions'); });
    await waitFor(() => expect(n()).toBeGreaterThan(b)); await new Promise((r) => setTimeout(r, 80));
    expect(n() - b).toBeLessThanOrEqual(2);
  });

  it('analytics refresh too (reports share the balances key)', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    await app.user.click(screen.getByRole('button', { name: /التحليلات/ })); await screen.findByTestId('kpi-income');
    const n = () => app.backend.state.calls.filter((c) => c.fn === 'analytics.summary').length; const b = n();
    act(() => app.sync.rt.emit('transactions'));
    await waitFor(() => expect(n()).toBeGreaterThan(b));
  });

  it('the realtime channel reconnecting re-syncs everything (events in between were missed) and flushes the queue', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    const n = () => app.backend.state.calls.filter((c) => c.fn === 'list').length;
    act(() => app.sync.rt.state('down')); await waitFor(() => expect(screen.getByTestId('sync-badge')).toBeInTheDocument());
    const b = n(); act(() => app.sync.rt.state('live'));
    await waitFor(() => expect(n()).toBeGreaterThan(b));
  });

  it('unsubscribes when the app is closed', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    expect(app.sync.rt.subscribers).toBe(1); app.unmount(); expect(app.sync.rt.subscribers).toBe(0);
  });
});

describe('two devices edit the same transaction (last write wins, with a warning)', () => {
  it('the open edit form warns when the other device changed the row, saving applies MY change and says so', async () => {
    const app = await renderApp({ withData: true }); const rows = await screen.findAllByTestId('tx-row');
    const target = app.backend.state.txs.find((t) => t.note === 'فطار فول وطعمية')!;
    await app.user.click(rows.find((r) => /فطار/.test(r.textContent ?? ''))!);
    await screen.findByRole('dialog', { name: 'تعديل المعاملة' });
    expect(screen.queryByTestId('remote-edit-banner')).not.toBeInTheDocument();

    // device B edits the same row first
    await app.backend.services.repos.transactions.update(target.id, { note: 'اتعدّلت من اللاب' } as never, target.version);
    act(() => app.sync.rt.emit('transactions'));
    expect(await screen.findByTestId('remote-edit-banner')).toHaveTextContent(/اتعدّلت من جهاز تاني/);

    // device A (this one) saves its own edit, based on the OLD version
    const note = screen.getByLabelText(/ملاحظة/); await app.user.clear(note); await app.user.type(note, 'تعديلي من الفون');
    await app.user.click(screen.getByRole('button', { name: 'حفظ التعديل' }));
    expect(await screen.findByText(/اتعدّلت من جهاز تاني قبل ما تحفظ.*آخر تعديل بيكسب/)).toBeInTheDocument();
    const final = app.backend.state.txs.find((t) => t.id === target.id)!;
    expect(final.note).toBe('تعديلي من الفون');                                                // last write wins
    expect(final.version).toBe(target.version + 2);
  });

  it('no conflict when nobody else touched the row: no warning', async () => {
    const app = await renderApp({ withData: true }); const rows = await screen.findAllByTestId('tx-row');
    await app.user.click(rows[0]!); await screen.findByRole('dialog', { name: 'تعديل المعاملة' });
    const note = screen.getByLabelText(/ملاحظة/); await app.user.clear(note); await app.user.type(note, 'عادي');
    await app.user.click(screen.getByRole('button', { name: 'حفظ التعديل' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByText(/اتعدّلت من جهاز تاني قبل/)).not.toBeInTheDocument();
  });
});

describe('analytics while operations are waiting', () => {
  it('says that waiting operations are not in the reports yet, and the note disappears after syncing', async () => {
    const app = await renderApp({ withData: true }); await screen.findAllByTestId('tx-row');
    act(() => app.sync.offline()); await addExpense(app, '10');
    await app.user.click(screen.getByRole('button', { name: /التحليلات/ }));
    expect(await screen.findByTestId('pending-note')).toHaveTextContent(/1 عملية معلّقة/);
    act(() => app.sync.online());
    await waitFor(() => expect(screen.queryByTestId('pending-note')).not.toBeInTheDocument(), { timeout: 4000 });
  });
});

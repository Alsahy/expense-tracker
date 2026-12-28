import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { AppError } from '@expense/shared';
import { FAKE } from '@/testing/fakeRepos';
import { renderApp } from '@/testing/harness';

const clean = (s: string | null | undefined) => (s ?? '').replace(/[‎‏‪-‮⁦-⁩ ]/g, ' ').replace(/\s+/g, ' ').trim();
type Backend = Awaited<ReturnType<typeof renderApp>>['backend'];
const callsOf = (b: Backend, fn: string) => b.state.calls.filter((c) => c.fn === fn);
const lastFilter = (b: Backend, fn = 'analytics.summary') => callsOf(b, fn).at(-1)!.args[0] as { from: string; to: string; accountIds?: string[]; currency?: string | null };

async function openAnalytics(o: Parameters<typeof renderApp>[0] = { withData: true }) {
  const app = await renderApp(o);
  await app.user.click(screen.getByRole('button', { name: /التحليلات/ }));
  await screen.findByTestId('analytics-screen');
  await screen.findByTestId('kpi-income');
  return app;
}
const text = (id: string) => clean(screen.getByTestId(id).textContent);

describe('Analytics: numbers from the database are shown as given', () => {
  it('summary KPIs (base currency): income, expense, net, daily average', async () => {
    await openAnalytics();
    expect(text('kpi-income')).toBe('19,500.00 ج.م');
    expect(text('kpi-expense')).toBe('2,505.00 ج.م');
    expect(text('kpi-net')).toMatch(/\+?16,995\.00 ج\.م/);
    expect(text('kpi-avg')).toBe('41.75 ج.م');
    expect(clean(screen.getByTestId('summary').textContent)).toMatch(/على 60 يوم/);
    expect(text('currency-note')).toMatch(/عملة الأساس \(EGP\).*سعر الصرف المحفوظ وقت كل معاملة/);
  });

  it('categories: list with amounts + percentages, a donut, and the top-5 list', async () => {
    await openAnalytics();
    const rows = within(screen.getByTestId('category-list')).getAllByRole('listitem').map((r) => clean(r.textContent));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/بقالة وسوبرماركت.*2 معاملة.*1,550\.00 ج\.م.*61\.9%/);
    expect(rows[1]).toMatch(/أكل وشرب.*3 معاملة.*950\.00 ج\.م.*37\.9%/);
    expect(screen.getAllByTestId('donut-slice')).toHaveLength(3);
    expect(within(screen.getByTestId('top-categories')).getAllByRole('listitem')).toHaveLength(3);
  });

  it('tapping a category lists ITS transactions (same period), a split payment is marked once', async () => {
    const app = await openAnalytics();
    await app.user.click(screen.getByRole('button', { name: 'معاملات أكل وشرب' }));
    const sheet = await screen.findByTestId('drill-sheet');
    const f = callsOf(app.backend, 'analytics.entries').at(-1)!;
    expect(f.args[1]).toMatchObject({ categoryId: 'c-food', sort: 'date' });
    const items = within(await within(sheet).findByTestId('drill-list')).getAllByTestId('entry-row').map((r) => clean(r.textContent));
    expect(items[0]).toMatch(/غدا.*150\.00 ج\.م/);
    expect(items[1]).toMatch(/عزومة.*مقسّمة على 2 مصادر.*500\.00 ج\.م/);
    expect(clean(sheet.textContent)).toMatch(/3 معاملة/);
    await app.user.click(screen.getByRole('button', { name: 'إغلاق' }));
    await waitFor(() => expect(screen.queryByTestId('drill-sheet')).not.toBeInTheDocument());
  });

  it('top 5 transactions, monthly comparison with the net per month, and the sources table', async () => {
    await openAnalytics();
    const top = within(screen.getByTestId('top-transactions')).getAllByTestId('entry-row').map((r) => clean(r.textContent));
    expect(top[0]).toMatch(/هايبر.*1,000\.00 ج\.م/);
    const row = (m: string) => clean(screen.getByTestId('monthly-table').querySelector(`[data-month="${m}"]`)!.textContent);
    expect(row('2026-09')).toMatch(/10,000\.00.*1,800\.00.*\+?8,200\.00/);
    expect(row('2026-10')).toMatch(/9,500\.00.*705\.00.*\+?8,795\.00/);
    expect(row('2026-11')).toMatch(/0\.00.*140\.00.*-140\.00/);             // negative net
    const src = screen.getAllByTestId('source-row');
    expect(src.map((r) => r.getAttribute('data-account'))).toEqual(['كاش', 'محفظة موبايل', 'فيزا دولار']);
    expect(clean(src[0]!.textContent)).toMatch(/دخل\s*14,000\.00 ج\.م.*صرف\s*755\.00 ج\.م/);
  });
});

describe('Analytics: filters', () => {
  it('presets send the right dates (today = Sat 2026-11-28)', async () => {
    const app = await openAnalytics();
    expect(lastFilter(app.backend)).toMatchObject({ from: '2026-11-01', to: '2026-11-28', currency: null });   // default: this month
    for (const [label, from] of [['آخر 3 شهور', '2026-08-29'], ['اليوم', '2026-11-28']] as const) {
      await app.user.click(screen.getByRole('radio', { name: label }));
      await waitFor(() => expect(lastFilter(app.backend)).toMatchObject({ from, to: '2026-11-28' }));
    }
  });

  it('custom period: dates are sent; a reversed range shows a message and sends NOTHING', async () => {
    const app = await openAnalytics();
    await app.user.click(screen.getByRole('radio', { name: 'مخصص' }));
    fireEvent.change(screen.getByLabelText('من تاريخ'), { target: { value: '2026-09-01' } });
    fireEvent.change(screen.getByLabelText('إلى تاريخ'), { target: { value: '2026-09-30' } });
    await waitFor(() => expect(lastFilter(app.backend)).toMatchObject({ from: '2026-09-01', to: '2026-09-30' }));
    const before = callsOf(app.backend, 'analytics.summary').length;
    fireEvent.change(screen.getByLabelText('من تاريخ'), { target: { value: '2026-10-15' } });
    expect((await screen.findByRole('alert')).textContent).toMatch(/البداية لازم يسبق النهاية/);
    expect(callsOf(app.backend, 'analytics.summary')).toHaveLength(before);
    expect(screen.queryByTestId('summary')).not.toBeInTheDocument();
  });

  it('sources: "all" by default; pick one or several; "all" resets', async () => {
    const app = await openAnalytics();
    const group = screen.getByRole('group', { name: 'المصادر' });
    expect(within(group).getByRole('button', { name: 'كل المصادر' })).toHaveAttribute('aria-pressed', 'true');
    await app.user.click(within(group).getByRole('button', { name: 'محفظة موبايل' }));
    await waitFor(() => expect(lastFilter(app.backend).accountIds).toEqual([FAKE.wallet]));
    expect(text('kpi-expense')).toBe('200.00 ج.م');
    await app.user.click(within(group).getByRole('button', { name: 'فيزا' }));
    await waitFor(() => expect(lastFilter(app.backend).accountIds).toEqual([FAKE.wallet, FAKE.visa]));
    await app.user.click(within(group).getByRole('button', { name: 'محفظة موبايل' }));
    await waitFor(() => expect(lastFilter(app.backend).accountIds).toEqual([FAKE.visa]));
    await app.user.click(within(group).getByRole('button', { name: 'كل المصادر' }));
    await waitFor(() => expect(text('kpi-expense')).toBe('2,505.00 ج.م'));
    expect(within(group).getByRole('button', { name: 'كل المصادر' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('single-currency filter (USD): own currency everywhere, only USD sources are offered, the filter is sent', async () => {
    const app = await openAnalytics();
    await app.user.selectOptions(screen.getByLabelText('عملة التقرير'), 'USD');
    await waitFor(() => expect(lastFilter(app.backend).currency).toBe('USD'));
    await waitFor(() => expect(text('kpi-expense')).toBe('30.00 $'));
    expect(text('kpi-income')).toBe('100.00 $');
    expect(text('currency-note')).toMatch(/بـ USD بس/);
    expect(clean(within(screen.getByTestId('category-list')).getByRole('listitem').textContent)).toMatch(/30\.00 \$.*100\.0%/);
    const group = screen.getByRole('group', { name: 'المصادر' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['كل المصادر', 'فيزا دولار']);
    expect(screen.getAllByTestId('source-row').map((r) => r.getAttribute('data-account'))).toEqual(['فيزا دولار']);
    await app.user.selectOptions(screen.getByLabelText('عملة التقرير'), '');
    await waitFor(() => expect(text('kpi-expense')).toBe('2,505.00 ج.م'));
  });

  it('changing the currency clears a source selection that no longer applies', async () => {
    const app = await openAnalytics();
    await app.user.click(within(screen.getByRole('group', { name: 'المصادر' })).getByRole('button', { name: 'كاش' }));
    await waitFor(() => expect(lastFilter(app.backend).accountIds).toEqual([FAKE.cash]));
    await app.user.selectOptions(screen.getByLabelText('عملة التقرير'), 'USD');
    await waitFor(() => expect(lastFilter(app.backend)).toMatchObject({ currency: 'USD', accountIds: [] }));
  });

  it('trend bucket: day for a month, week for 3 months, and it can be switched by hand', async () => {
    const app = await openAnalytics();
    expect(callsOf(app.backend, 'analytics.trend').at(-1)!.args[1]).toBe('day');
    await app.user.click(screen.getByRole('radio', { name: 'آخر 3 شهور' }));
    await waitFor(() => expect(callsOf(app.backend, 'analytics.trend').at(-1)!.args[1]).toBe('week'));
    await app.user.click(screen.getByRole('radio', { name: 'يومي' }));
    await waitFor(() => expect(callsOf(app.backend, 'analytics.trend').at(-1)!.args[1]).toBe('day'));
    expect(screen.getByTestId('trend-chart')).toHaveAttribute('role', 'img');
  });

  it('the month-by-month chart always asks for 6 months, whatever the period', async () => {
    const app = await openAnalytics();
    await app.user.click(screen.getByRole('radio', { name: 'اليوم' }));
    await waitFor(() => expect(lastFilter(app.backend, 'analytics.monthly')).toMatchObject({ from: '2026-06-01', to: '2026-11-28' }));
  });
});

describe('Analytics: balance, FX and runway', () => {
  it('total balance in base currency with the rates date, runway days from the average', async () => {
    const app = await openAnalytics();
    expect(text('runway-total')).toBe('15,000.00 ج.م');
    expect(text('rates-date')).toMatch(/آخر تحديث لأسعار الصرف المستخدمة: 2026-11-28/);
    expect(text('runway-days')).toMatch(/فلوسك تكفي حوالي 300 يوم/);
    expect(text('runway-days')).toMatch(/متوسط صرف 50\.00 ج\.م يوميًا \(آخر 30 يوم\)/);
    await app.user.click(screen.getByRole('radio', { name: 'آخر 7 يوم' }));
    await waitFor(() => expect(callsOf(app.backend, 'analytics.runway').at(-1)!.args[0]).toBe(7));
  });

  it('runway ignores the source/currency filters (always all sources, all currencies)', async () => {
    const app = await openAnalytics();
    const n = callsOf(app.backend, 'analytics.runway').length;
    await app.user.selectOptions(screen.getByLabelText('عملة التقرير'), 'USD');
    await waitFor(() => expect(text('kpi-expense')).toBe('30.00 $'));
    expect(callsOf(app.backend, 'analytics.runway')).toHaveLength(n);
    expect(text('runway-total')).toBe('15,000.00 ج.م');
  });

  it('FX gain/loss (optional): shows the gain with both valuations', async () => {
    await openAnalytics();
    const fx = screen.getByTestId('fx-effect');
    fireEvent.click(within(fx).getByText(/أرباح\/خسائر فروق العملة/));
    const usd = clean(within(fx).getByTestId('fx-USD').textContent);
    expect(usd).toMatch(/صافي الحركة 70\.00 \$/);
    expect(usd).toMatch(/بسعر يوم الإدخال 3,950\.00 ج\.م/); expect(usd).toMatch(/بآخر سعر 4,200\.00 ج\.م/);
    expect(usd).toMatch(/ربح فروق عملة 250\.00 ج\.م/);
  });
});

describe('Analytics: budgets', () => {
  const seed = (b: Backend) => { b.state.budgets = [
    { id: 'c-food', name: 'أكل وشرب', limit: 7000, spent: 6000, alert: 80 },        // 85.7% -> near
    { id: 'c-trans', name: 'مواصلات', limit: 5000, spent: 8000, alert: 80 },        // 160% -> over
    { id: 'c-groc', name: 'بقالة وسوبرماركت', limit: 100000, spent: 0, alert: 80 }, // ok
  ]; };

  it('progress bars with a text status (never colour only) and an alert banner for near/over', async () => {
    const app = await renderApp({ withData: true }); seed(app.backend);
    await app.user.click(screen.getByRole('button', { name: /التحليلات/ }));
    const rows = await screen.findAllByTestId('budget-row');
    const by = (n: string) => rows.find((r) => r.getAttribute('data-category') === n)!;
    expect(within(by('أكل وشرب')).getByText('قريب من الحد')).toBeInTheDocument();
    expect(within(by('مواصلات')).getByText('تعدّت الحد')).toBeInTheDocument();
    expect(within(by('بقالة وسوبرماركت')).getByText('في الحدود')).toBeInTheDocument();
    expect(within(by('مواصلات')).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');       // capped at 100 for the bar
    expect(within(by('مواصلات')).getByRole('progressbar')).toHaveAttribute('aria-valuetext', '160%');     // ...but the real number is announced
    const alerts = clean(screen.getByTestId('budget-alerts').textContent);
    expect(alerts).toMatch(/عدّيت ميزانية مواصلات \(160%\)/); expect(alerts).toMatch(/قربت من حد أكل وشرب \(85\.7%\)/);
    expect(alerts).not.toMatch(/بقالة/);
    expect(callsOf(app.backend, 'analytics.budgets').at(-1)!.args[0]).toBe('2026-11-01');                  // the month of the period's end
  });

  it('no budgets: an empty message and NO alert banner', async () => {
    await openAnalytics();
    expect(screen.getByText(/مفيش ميزانيات/)).toBeInTheDocument();
    expect(screen.queryByTestId('budget-alerts')).not.toBeInTheDocument();
  });

  it('add a budget for a category, then it shows; income/system-excluded categories are not offered', async () => {
    const app = await openAnalytics();
    await app.user.click(screen.getByRole('button', { name: /ميزانية لفئة/ }));
    const sheet = await screen.findByTestId('budget-sheet');
    const options = within(within(sheet).getByLabelText('فئة الميزانية')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toContain('أكل وشرب'); expect(options).not.toContain('ادخار وطوارئ'); expect(options).not.toContain('تسوية رصيد'); expect(options).not.toContain('راتب');
    await app.user.click(within(sheet).getByRole('button', { name: 'حفظ الميزانية' }));
    expect((await within(sheet).findByRole('alert')).textContent).toMatch(/اختار الفئة/);
    await app.user.selectOptions(within(sheet).getByLabelText('فئة الميزانية'), FAKE.cats.food!);
    await app.user.click(within(sheet).getByRole('button', { name: 'حفظ الميزانية' }));
    expect((await within(sheet).findByRole('alert')).textContent).toMatch(/أكبر من صفر/);
    await app.user.type(within(sheet).getByLabelText('الحد الشهري'), '1500');
    await app.user.selectOptions(within(sheet).getByLabelText('نسبة التنبيه'), '90');
    await app.user.click(within(sheet).getByRole('button', { name: 'حفظ الميزانية' }));
    await waitFor(() => expect(screen.queryByTestId('budget-sheet')).not.toBeInTheDocument());
    expect(callsOf(app.backend, 'analytics.setBudget').at(-1)!.args.slice(1)).toEqual([150000, 90]);
    await waitFor(() => expect(screen.getAllByTestId('budget-row')).toHaveLength(1));
  });

  it('edit then remove a budget', async () => {
    const app = await renderApp({ withData: true }); seed(app.backend);
    await app.user.click(screen.getByRole('button', { name: /التحليلات/ }));
    await app.user.click(await screen.findByRole('button', { name: 'تعديل ميزانية مواصلات' }));
    const sheet = await screen.findByTestId('budget-sheet');
    expect(within(sheet).getByLabelText('فئة الميزانية')).toBeDisabled();
    expect((within(sheet).getByLabelText('الحد الشهري') as HTMLInputElement).value).toBe('50');
    await app.user.click(within(sheet).getByRole('button', { name: 'إزالة الميزانية' }));
    await waitFor(() => expect(screen.queryByTestId('budget-sheet')).not.toBeInTheDocument());
    expect(callsOf(app.backend, 'analytics.setBudget').at(-1)!.args.slice(1, 2)).toEqual([null]);
    await waitFor(() => expect(screen.getAllByTestId('budget-row').map((r) => r.getAttribute('data-category'))).not.toContain('مواصلات'));
  });
});

describe('Analytics: export, states, freshness', () => {
  async function csvOf(app: Awaited<ReturnType<typeof renderApp>>) {
    let blob: Blob | undefined;
    const spy = vi.fn((b: Blob) => { blob = b; return 'blob:x'; });
    Object.assign(URL, { createObjectURL: spy, revokeObjectURL: vi.fn() });
    await app.user.click(screen.getByRole('button', { name: /تصدير CSV/ }));
    expect(spy).toHaveBeenCalledTimes(1);
    const text = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.readAsText(blob!); });
    return { text, type: blob!.type };
  }

  it('exports the SAME numbers that are on screen, as UTF-8 CSV', async () => {
    const app = await openAnalytics();
    const { text, type } = await csvOf(app);
    expect(type).toMatch(/text\/csv/);
    expect(text).toContain('من,2026-11-01,إلى,2026-11-28');
    expect(text).toContain('الدخل,19500.00'); expect(text).toContain('المصروف,2505.00'); expect(text).toContain('الصافي,16995.00');
    expect(text).toContain('بقالة وسوبرماركت,1550.00,61.9,2');
    expect(text).toContain('2026-11,0.00,140.00,-140.00');
    expect(text).toContain('كل المصادر');
  });

  it('the export honours the filters (USD only: USD units, the currency is stated)', async () => {
    const app = await openAnalytics();
    await app.user.selectOptions(screen.getByLabelText('عملة التقرير'), 'USD');
    await waitFor(() => expect(text('kpi-expense')).toBe('30.00 $'));
    const { text: csv } = await csvOf(app);
    expect(csv).toContain('العملة,USD (عملة واحدة بوحداتها)');
    expect(csv).toContain('المصروف,30.00'); expect(csv).toContain('الدخل,100.00');
  });

  it('loading skeletons first, then the data', async () => {
    const app = await renderApp({ withData: true, latencyMs: 40 });
    await app.user.click(screen.getByRole('button', { name: /التحليلات/ }));
    expect((await screen.findAllByRole('status')).length).toBeGreaterThan(0);
    await screen.findByTestId('kpi-income');
  });

  it('a failing report shows an Arabic error with a retry that works', async () => {
    const app = await renderApp({ withData: true });
    await app.user.click(screen.getByRole('button', { name: /التحليلات/ }));
    await screen.findByTestId('kpi-income');
    app.backend.state.failNext = new AppError('network');
    await app.user.click(screen.getByRole('radio', { name: 'اليوم' }));
    const retry = await screen.findByRole('button', { name: /حاول تاني|إعادة/ });
    await app.user.click(retry);
    await screen.findByTestId('kpi-income');
  });

  it('reports refresh by themselves after anything that changes balances (transactions, accounts)', async () => {
    const app = await openAnalytics();
    const n = callsOf(app.backend, 'analytics.summary').length;
    await app.client.invalidateQueries({ queryKey: ['balances'] });
    await waitFor(() => expect(callsOf(app.backend, 'analytics.summary').length).toBeGreaterThan(n));
  });

  it('with no data at all: zeros and empty states, no crash', async () => {
    await openAnalytics({ withData: false });
    expect(text('kpi-expense')).toMatch(/ج\.م/);
  });
});

import { useMemo, useState, type ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download, Pencil, Plus, TriangleAlert } from 'lucide-react';
import { fromMinor } from '@expense/shared';
import { Donut } from '@/ui/Donut';
import { Money, fmt } from '@/ui/money';
import { EmptyState, ErrorBox, LoadingBlock } from '@/ui/states';
import { Sheet } from '@/ui/Sheet';
import {
  useBudgets, useByAccount, useByCategory, useEntries, useFxEffect, useMonthly, useRunway, useSummary, useTrend,
} from '@/data/analyticsData';
import type { BudgetRow, CategoryRow, EntryRow } from '@/api/repositories';
import type { FormCtx } from '../add/formLogic';
import { PALETTE } from '../accounts/accountsLogic';
import { BudgetSheet } from './BudgetSheet';
import { useSyncStatus } from '@/sync/context';
import {
  PRESET_LABEL, addDays, budgetAlerts, buildReportCsv, isPeriod, monthStart, monthlyPeriod, resolvePeriod, toReportFilter, toggleAccount, trendBucket, type Preset,
} from './analyticsLogic';

const chip = (on: boolean) => `min-h-[44px] rounded-full px-4 text-sm font-semibold whitespace-nowrap ${on ? 'bg-brand text-on-brand' : 'bg-raised'}`;
const card = 'rounded-3xl bg-surface p-4 ring-1 ring-line';
const catColor = (c: { color: string | null }, i: number) => c.color ?? PALETTE[i % PALETTE.length]!;

function Section({ title, note, children, testId }: { title: string; note?: string; children: ReactNode; testId?: string }) {
  return (
    <section aria-label={title} className={card} data-testid={testId}>
      <h3 className="font-bold">{title}</h3>
      {note && <p className="mb-2 text-xs text-mute">{note}</p>}
      <div className={note ? '' : 'mt-2'}>{children}</div>
    </section>
  );
}
const Async = ({ q, rows = 2, children }: { q: { isLoading: boolean; error: unknown; data?: unknown; refetch: () => unknown }; rows?: number; children: ReactNode }) =>
  q.isLoading ? <LoadingBlock rows={rows} /> : q.error && q.data === undefined ? <ErrorBox error={q.error} onRetry={() => void q.refetch()} /> : <>{children}</>;

export function AnalyticsScreen({ ctx, onExport }: { ctx: FormCtx; /** test hook: receives the CSV text instead of downloading it */ onExport?: (csv: string, filename: string) => void }) {
  const sync = useSyncStatus();
  const [preset, setPreset] = useState<Preset>('month');
  const [custom, setCustom] = useState<{ from: string; to: string }>({ from: addDays(ctx.today, -29), to: ctx.today });
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [currency, setCurrency] = useState<string | null>(null);
  const [bucketOverride, setBucketOverride] = useState<'day' | 'week' | null>(null);
  const [runwayWindow, setRunwayWindow] = useState(30);
  const [drill, setDrill] = useState<CategoryRow | null>(null);
  const [budgetDialog, setBudgetDialog] = useState<{ existing?: BudgetRow } | null>(null);

  const resolved = resolvePeriod(preset, ctx.today, custom);
  const period = isPeriod(resolved) ? resolved : null;
  const filter = useMemo(() => (period ? toReportFilter({ period, accountIds, currency }) : null), [period?.from, period?.to, accountIds, currency]); // eslint-disable-line react-hooks/exhaustive-deps
  const mFilter = useMemo(() => (period ? toReportFilter({ period: monthlyPeriod(period), accountIds, currency }) : null), [period?.from, period?.to, accountIds, currency]); // eslint-disable-line react-hooks/exhaustive-deps
  const bucket = bucketOverride ?? (period ? trendBucket(period) : 'day');

  const summary = useSummary(filter); const cats = useByCategory(filter); const trend = useTrend(filter, bucket);
  const monthly = useMonthly(mFilter); const sources = useByAccount(filter);
  const topTx = useEntries(filter, { limit: 5 });
  const runway = useRunway(runwayWindow); const fx = useFxEffect();
  const budgetMonth = period ? monthStart(period.to) : null;
  const budgets = useBudgets(budgetMonth);

  const shown = currency ?? ctx.baseCurrency;               // currency the report is expressed in
  const digits = ctx.registry.has(shown) ? ctx.registry.digits(shown) : 2;
  const m = (minor: number, code = shown, o: { signed?: boolean } = {}) => fmt(minor, code, ctx.registry, o);
  const currencies = useMemo(() => [...new Set([ctx.baseCurrency, ...ctx.accounts.map((a) => a.currencyCode)])], [ctx]);
  const visibleSources = currency ? ctx.accounts.filter((a) => a.currencyCode === currency) : ctx.accounts;
  const alerts = budgetAlerts(budgets.data ?? []);
  const catList = cats.data ?? [];
  const slices = catList.map((c, i) => ({ id: c.categoryId ?? '__none__', name: c.name, color: catColor(c, i), baseMinor: c.totalMinor, pct: c.percent }));

  const exportCsv = () => {
    if (!period) return;
    const csv = buildReportCsv({
      period, currencyLabel: currency ? `${currency} (عملة واحدة بوحداتها)` : `${ctx.baseCurrency} (عملة الأساس)`, digits,
      sourcesLabel: accountIds.length ? ctx.accounts.filter((a) => accountIds.includes(a.id)).map((a) => a.name).join(' / ') : 'كل المصادر',
      summary: summary.data, categories: catList, trend: trend.data ?? [], monthly: monthly.data ?? [], accounts: sources.data ?? [], topEntries: topTx.data ?? [], trendBucket: bucket,
    });
    const name = `report_${period.from}_${period.to}.csv`;
    if (onExport) { onExport(csv, name); return; }
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const axis = (v: number) => (Math.abs(v) >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v));
  const major = (minor: number) => Number(fromMinor(minor, digits));
  const tipFmt = (v: number) => fmt(Math.round(v * 10 ** digits), shown, ctx.registry);
  const chartData = (trend.data ?? []).map((t) => ({ label: t.bucket.slice(5), 'المصروف': major(t.expenseMinor), 'الدخل': major(t.incomeMinor) }));
  const monthData = (monthly.data ?? []).map((r) => ({ label: r.month.slice(0, 7), 'الدخل': major(r.incomeMinor), 'المصروف': major(r.expenseMinor) }));

  return (
    <div className="space-y-4" data-testid="analytics-screen">
      {sync.pending > 0 && <p role="status" data-testid="pending-note" className="rounded-2xl bg-amber-500/15 p-3 text-sm font-medium">فيه {sync.pending} عملية معلّقة لسه مش داخلة في التقارير. هتظهر أول ما تتزامن.</p>}
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xl font-bold">التحليلات</h2>
        <button type="button" onClick={exportCsv} disabled={!period || summary.isLoading} className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-raised px-3 font-semibold disabled:opacity-50"><Download className="h-5 w-5" aria-hidden="true" />تصدير CSV</button>
      </div>

      {/* ----------------------------------------------------------- filters */}
      <section aria-label="الفلاتر" className={`${card} space-y-3`}>
        <div role="radiogroup" aria-label="الفترة" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {(Object.keys(PRESET_LABEL) as Preset[]).map((p) => <button key={p} type="button" role="radio" aria-checked={preset === p} onClick={() => setPreset(p)} className={chip(preset === p)}>{PRESET_LABEL[p]}</button>)}
        </div>
        {preset === 'custom' && (
          <div className="grid grid-cols-2 gap-2">
            <label className="text-sm font-semibold text-mute">من<input type="date" aria-label="من تاريخ" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="num mt-1 h-12 w-full rounded-xl border border-line bg-bg px-2 text-base text-ink" /></label>
            <label className="text-sm font-semibold text-mute">إلى<input type="date" aria-label="إلى تاريخ" value={custom.to} min={custom.from} max={ctx.today} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="num mt-1 h-12 w-full rounded-xl border border-line bg-bg px-2 text-base text-ink" /></label>
          </div>
        )}
        {!period && <p role="alert" className="rounded-xl bg-expense/10 p-2 text-sm font-semibold text-expense">{(resolved as { error: string }).error}</p>}
        <div>
          <p className="mb-1 text-sm font-semibold text-mute">المصادر</p>
          <div role="group" aria-label="المصادر" className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={accountIds.length === 0} onClick={() => setAccountIds([])} className={chip(accountIds.length === 0)}>كل المصادر</button>
            {visibleSources.map((a) => <button key={a.id} type="button" aria-pressed={accountIds.includes(a.id)} onClick={() => setAccountIds((s) => toggleAccount(s, a.id))} className={chip(accountIds.includes(a.id))}>{a.name}</button>)}
          </div>
        </div>
        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">العملة</span>
          <select aria-label="عملة التقرير" value={currency ?? ''} onChange={(e) => { setCurrency(e.target.value || null); setAccountIds([]); }} className="h-12 w-full rounded-xl border border-line bg-bg px-3 text-base">
            <option value="">الكل بعملة الأساس ({ctx.baseCurrency})</option>
            {currencies.map((c) => <option key={c} value={c}>{c} فقط (بعملتها الأصلية)</option>)}
          </select></label>
        <p className="text-xs text-mute" data-testid="currency-note">{currency ? `الأرقام بـ ${currency} بس، من مصادر ومعاملات ${currency} فقط.` : `كل الأرقام بعملة الأساس (${ctx.baseCurrency}) بسعر الصرف المحفوظ وقت كل معاملة.`}</p>
      </section>

      {period && (
        <>
          {/* -------------------------------------------------------- summary */}
          <Section title="ملخص الفترة" testId="summary">
            <Async q={summary}>{summary.data && (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-mute">الدخل</dt><dd className="text-lg font-bold text-income" data-testid="kpi-income"><span className="num">{m(summary.data.incomeMinor)}</span></dd></div>
                <div><dt className="text-mute">المصروف</dt><dd className="text-lg font-bold text-expense" data-testid="kpi-expense"><span className="num">{m(summary.data.expenseMinor)}</span></dd></div>
                <div><dt className="text-mute">الصافي</dt><dd className={`text-lg font-bold ${summary.data.netMinor < 0 ? 'text-expense' : ''}`} data-testid="kpi-net"><span className="num">{m(summary.data.netMinor, shown, { signed: true })}</span></dd></div>
                <div><dt className="text-mute">متوسط الصرف اليومي</dt><dd className="text-lg font-bold" data-testid="kpi-avg"><span className="num">{m(summary.data.avgDailyExpenseMinor)}</span></dd><dd className="text-xs text-mute">على {summary.data.days} يوم</dd></div>
                {(summary.data.otherInMinor > 0 || summary.data.otherOutMinor > 0) && <div className="col-span-2 rounded-xl bg-raised p-2 text-xs text-mute" role="note">خارج الدخل والمصروف: ديون/ادخار/تسويات — دخل <span className="num">{m(summary.data.otherInMinor)}</span> · خرج <span className="num">{m(summary.data.otherOutMinor)}</span></div>}
              </dl>)}</Async>
          </Section>

          {/* --------------------------------------------------------- runway */}
          <Section title="رصيدك وكم يوم يكفيك" note="كل المصادر وكل العملات بعملة الأساس (مش متأثر بفلتر المصدر أو العملة)." testId="runway">
            <Async q={runway}>{runway.data && (() => { const r = runway.data; return (
              <div className="space-y-2">
                <p className="text-sm text-mute">إجمالي الرصيد</p>
                <p className="text-2xl font-bold" data-testid="runway-total"><Money minor={r.totalBaseMinor} code={r.baseCurrency} registry={ctx.registry} /></p>
                <p className="text-xs text-mute" data-testid="rates-date">{r.oldestRateDate ? `آخر تحديث لأسعار الصرف المستخدمة: ${r.oldestRateDate}` : 'كل أرصدتك بعملة الأساس (مفيش أسعار مستخدمة)'}</p>
                {r.currenciesMissing > 0 && <p role="note" className="rounded-xl bg-amber-500/15 p-2 text-sm font-medium text-amber-700 dark:text-amber-300">فيه {r.currenciesMissing} عملة مفيش لها سعر صرف، فمش محسوبة في الإجمالي. أضف السعر من «العملات والأسعار».</p>}
                <div className="rounded-2xl bg-raised p-3" data-testid="runway-days">
                  {!r.hasExpenses ? <p>مفيش مصاريف مسجلة لسه، فمفيش متوسط صرف نحسب عليه.</p>
                    : r.runwayDays === null ? <p>الرصيد صفر أو سالب، فمفيش أيام متبقية.</p>
                    : <p className="font-bold">فلوسك تكفي حوالي <span className="num text-2xl">{r.runwayDays}</span> يوم</p>}
                  {r.hasExpenses && <p className="mt-1 text-xs text-mute">على متوسط صرف <span className="num">{m(r.avgDailyExpenseMinor, r.baseCurrency)}</span> يوميًا (آخر {r.windowDays} يوم). مفيش دخل ثابت محسوب: ده بس لو فضلت بنفس معدل الصرف.</p>}
                </div>
                <div role="radiogroup" aria-label="مدة حساب المتوسط" className="flex gap-2">
                  {[7, 30, 90].map((d) => <button key={d} type="button" role="radio" aria-checked={runwayWindow === d} onClick={() => setRunwayWindow(d)} className={chip(runwayWindow === d)}>آخر {d} يوم</button>)}
                </div>
              </div>); })()}</Async>
            {(fx.data?.length ?? 0) > 0 && (
              <details className="mt-3 rounded-2xl bg-raised p-3" data-testid="fx-effect">
                <summary className="min-h-[44px] cursor-pointer font-semibold">أرباح/خسائر فروق العملة (اختياري)</summary>
                <p className="mb-2 text-xs text-mute">حركة العملات الأجنبية (من غير الرصيد الافتتاحي) بسعر يوم كل معاملة، مقارنةً بنفس الحركة بآخر سعر صرف.</p>
                <ul className="space-y-2">{fx.data!.map((r) => (
                  <li key={r.currencyCode} className="rounded-xl bg-surface p-2 text-sm" data-testid={`fx-${r.currencyCode}`}>
                    <p className="font-bold">{r.currencyCode} · صافي الحركة <Money minor={r.netMinor} code={r.currencyCode} registry={ctx.registry} /></p>
                    <p className="text-xs text-mute">بسعر يوم الإدخال <Money minor={r.recordedBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} />{r.currentBaseMinor !== null && <> · بآخر سعر <Money minor={r.currentBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} /> ({r.rateDate})</>}</p>
                    {r.gainLossBaseMinor === null ? <p className="font-semibold text-expense">مفيش سعر صرف حالي</p>
                      : <p className={`font-bold ${r.gainLossBaseMinor < 0 ? 'text-expense' : 'text-income'}`}>{r.gainLossBaseMinor === 0 ? 'مفيش فرق' : r.gainLossBaseMinor > 0 ? 'ربح فروق عملة ' : 'خسارة فروق عملة '}{r.gainLossBaseMinor !== 0 && <Money minor={Math.abs(r.gainLossBaseMinor)} code={ctx.baseCurrency} registry={ctx.registry} />}</p>}
                  </li>))}</ul>
              </details>)}
          </Section>

          {/* ------------------------------------------------------ categories */}
          <Section title="توزيع المصاريف حسب الفئة" testId="categories">
            <Async q={cats} rows={3}>{catList.length === 0 ? <EmptyState title="مفيش مصاريف في الفترة دي" hint="جرّب فترة أو مصدر تاني." /> : (
              <div className="space-y-3">
                <Donut slices={slices} centerLabel="المصروف" centerValue={m(summary.data?.expenseMinor ?? 0)} ariaLabel={`توزيع المصاريف: ${catList.map((c) => `${c.name} ${c.percent}%`).join('، ')}`} />
                <ul className="divide-y divide-line" data-testid="category-list">{catList.map((c, i) => (
                  <li key={c.categoryId ?? '__none__'}><button type="button" onClick={() => setDrill(c)} aria-label={`معاملات ${c.name}`} className="flex min-h-[52px] w-full items-center gap-3 py-1 text-start">
                    <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: catColor(c, i) }} aria-hidden="true" />
                    <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{c.name}</span><span className="text-xs text-mute">{c.entries} معاملة</span></span>
                    <span className="text-end"><span className="num block font-bold">{m(c.totalMinor)}</span><span className="num text-xs text-mute">{c.percent.toFixed(1)}%</span></span>
                  </button></li>))}</ul>
                <div data-testid="top-categories"><h4 className="mb-1 text-sm font-bold text-mute">أكتر 5 فئات صرفًا</h4>
                  <ol className="list-inside list-decimal space-y-1 text-sm">{catList.slice(0, 5).map((c) => <li key={c.categoryId ?? '__none__'}>{c.name} — <span className="num font-semibold">{m(c.totalMinor)}</span></li>)}</ol></div>
              </div>)}</Async>
          </Section>

          {/* ------------------------------------------------------------ trend */}
          <Section title="اتجاه المصروف عبر الزمن" testId="trend">
            <div role="radiogroup" aria-label="تجميع الاتجاه" className="mb-2 flex gap-2">
              {(['day', 'week'] as const).map((b) => <button key={b} type="button" role="radio" aria-checked={bucket === b} onClick={() => setBucketOverride(b)} className={chip(bucket === b)}>{b === 'day' ? 'يومي' : 'أسبوعي'}</button>)}
            </div>
            <Async q={trend} rows={2}>
              <div dir="ltr" role="img" aria-label={`مصروف ${bucket === 'day' ? 'يومي' : 'أسبوعي'}: إجمالي ${m(summary.data?.expenseMinor ?? 0)}`} data-testid="trend-chart" className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart data={chartData} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--line))" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" /><YAxis tick={{ fontSize: 11 }} tickFormatter={axis} width={44} />
                    <Tooltip formatter={(v: number) => tipFmt(v)} /><Bar dataKey="المصروف" fill="rgb(var(--expense))" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Async>
          </Section>

          {/* ---------------------------------------------------------- monthly */}
          <Section title="الدخل مقابل المصروف شهريًا" note="آخر 6 شهور على الأقل لحد نهاية الفترة." testId="monthly">
            <Async q={monthly} rows={2}>
              <div dir="ltr" role="img" aria-label="مقارنة الدخل بالمصروف لكل شهر" data-testid="monthly-chart" className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <BarChart data={monthData} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--line))" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} tickFormatter={axis} width={44} />
                    <Tooltip formatter={(v: number) => tipFmt(v)} /><Legend />
                    <Bar dataKey="الدخل" fill="rgb(var(--income))" radius={[3, 3, 0, 0]} isAnimationActive={false} /><Bar dataKey="المصروف" fill="rgb(var(--expense))" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 text-xs" data-testid="monthly-table" role="table" aria-label="مقارنة شهرية">
                <div role="row" className="grid grid-cols-[4.2rem_1fr_1fr_1fr] gap-1 text-mute">
                  <span role="columnheader" className="font-semibold">الشهر</span><span role="columnheader" className="text-end font-semibold">دخل</span><span role="columnheader" className="text-end font-semibold">مصروف</span><span role="columnheader" className="text-end font-semibold">الصافي</span>
                </div>
                {(monthly.data ?? []).map((r) => (
                  <div role="row" key={r.month} className="grid grid-cols-[4.2rem_1fr_1fr_1fr] gap-1 whitespace-nowrap border-t border-line py-2" data-month={r.month.slice(0, 7)}>
                    <span role="rowheader" className="num font-semibold">{r.month.slice(0, 7)}</span><span role="cell" className="num text-end text-income">{m(r.incomeMinor)}</span><span role="cell" className="num text-end text-expense">{m(r.expenseMinor)}</span>
                    <span role="cell" className={`num text-end font-bold ${r.netMinor < 0 ? 'text-expense' : ''}`}>{m(r.netMinor, shown, { signed: true })}</span></div>))}
              </div>
            </Async>
          </Section>

          {/* --------------------------------------------------------- top tx */}
          <Section title="أعلى 5 معاملات" testId="top-transactions">
            <Async q={topTx}>{(topTx.data ?? []).length === 0 ? <p className="text-sm text-mute">مفيش معاملات.</p> : (
              <ol className="divide-y divide-line">{topTx.data!.map((e) => <EntryItem key={e.entryId} e={e} ctx={ctx} shown={shown} />)}</ol>)}</Async>
          </Section>

          {/* ---------------------------------------------------------- sources */}
          <Section title="التحليل حسب المصدر" note={currency ? undefined : 'بعملة الأساس. الجزء من معاملة مقسّمة بيتحسب على مصدره.'} testId="sources">
            <Async q={sources} rows={3}>
              <ul className="space-y-2">{(sources.data ?? []).map((a) => (
                <li key={a.accountId} className="rounded-2xl bg-raised p-3 text-sm" data-testid="source-row" data-account={a.name}>
                  <p className="font-bold">{a.name} <span className="num text-xs font-normal text-mute">{a.accountCurrency}</span></p>
                  <div className="mt-1 grid grid-cols-3 gap-2">
                    <div><p className="text-xs text-mute">دخل</p><p className="num font-semibold text-income">{m(a.incomeMinor)}</p></div>
                    <div><p className="text-xs text-mute">صرف</p><p className="num font-semibold text-expense">{m(a.expenseMinor)}</p></div>
                    <div><p className="text-xs text-mute">الصافي</p><p className={`num font-bold ${a.netMinor < 0 ? 'text-expense' : ''}`}>{m(a.netMinor, shown, { signed: true })}</p></div>
                  </div></li>))}</ul>
            </Async>
          </Section>

          {/* ---------------------------------------------------------- budgets */}
          <Section title="الميزانية الشهرية" note={`شهر ${budgetMonth?.slice(0, 7)} · بعملة الأساس (${ctx.baseCurrency}) · على كل المصادر`} testId="budgets">
            <Async q={budgets}>
              {(alerts.over.length > 0 || alerts.near.length > 0) && (
                <div role="status" data-testid="budget-alerts" className="mb-2 space-y-1 rounded-2xl bg-amber-500/15 p-3 text-sm font-semibold text-amber-800 dark:text-amber-200">
                  {alerts.over.map((b) => <p key={b.categoryId} className="flex items-start gap-1"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />عدّيت ميزانية {b.name} ({b.percent}%)</p>)}
                  {alerts.near.map((b) => <p key={b.categoryId} className="flex items-start gap-1"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />قربت من حد {b.name} ({b.percent}%)</p>)}
                </div>)}
              {(budgets.data ?? []).length === 0 ? <p className="text-sm text-mute">مفيش ميزانيات. حدّد حد شهري لأي فئة وهنتابعه.</p> : (
                <ul className="space-y-3">{budgets.data!.map((b) => (
                  <li key={b.categoryId} data-testid="budget-row" data-category={b.name}>
                    <div className="flex items-baseline justify-between gap-2"><span className="font-semibold">{b.name}</span>
                      <span className="text-xs font-bold" data-status={b.status}>{b.status === 'over' ? 'تعدّت الحد' : b.status === 'near' ? 'قريب من الحد' : 'في الحدود'}</span></div>
                    <div role="progressbar" aria-label={`ميزانية ${b.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(b.percent))} aria-valuetext={`${b.percent}%`} className="mt-1 h-3 overflow-hidden rounded-full bg-raised">
                      <div className={`h-full rounded-full ${b.status === 'over' ? 'bg-expense' : b.status === 'near' ? 'bg-amber-500' : 'bg-income'}`} style={{ width: `${Math.min(100, b.percent)}%` }} /></div>
                    <div className="mt-1 flex items-center justify-between text-xs text-mute"><span className="num">{m(b.spentMinor, ctx.baseCurrency)} / {m(b.budgetMinor, ctx.baseCurrency)} ({b.percent}%)</span>
                      <button type="button" aria-label={`تعديل ميزانية ${b.name}`} onClick={() => setBudgetDialog({ existing: b })} className="grid h-11 w-11 place-items-center rounded-full hover:bg-raised"><Pencil className="h-4 w-4" /></button></div>
                  </li>))}</ul>)}
              <button type="button" onClick={() => setBudgetDialog({})} className="mt-2 inline-flex min-h-[48px] items-center gap-1 rounded-xl bg-raised px-3 font-semibold"><Plus className="h-5 w-5" aria-hidden="true" />ميزانية لفئة</button>
            </Async>
          </Section>
        </>
      )}

      {drill && filter && <DrillSheet ctx={ctx} filter={filter} cat={drill} shown={shown} onClose={() => setDrill(null)} />}
      {budgetDialog && <BudgetSheet ctx={ctx} {...(budgetDialog.existing ? { existing: budgetDialog.existing } : {})} onClose={() => setBudgetDialog(null)} />}
    </div>
  );
}

function EntryItem({ e, ctx, shown }: { e: EntryRow; ctx: FormCtx; shown: string }) {
  return (
    <li className="flex items-center gap-3 py-2" data-testid="entry-row">
      <div className="min-w-0 flex-1"><p className="truncate font-semibold">{e.note || e.categoryName}</p>
        <p className="text-xs text-mute"><span className="num">{e.day}</span> · {e.categoryName}{e.parts > 1 && <span data-testid="split-badge"> · مقسّمة على {e.parts} مصادر</span>}</p></div>
      <span className="num font-bold">{fmt(e.amountMinor, shown, ctx.registry)}</span>
    </li>
  );
}

/** tap a category: its transactions in the same period / sources / currency (newest first) */
function DrillSheet({ ctx, filter, cat, shown, onClose }: { ctx: FormCtx; filter: ReturnType<typeof toReportFilter>; cat: CategoryRow; shown: string; onClose: () => void }) {
  const q = useEntries(filter, { categoryId: cat.categoryId, uncategorized: cat.categoryId === null, sort: 'date', limit: 200 });
  return (
    <Sheet title={`معاملات ${cat.name}`} onClose={onClose} testId="drill-sheet">
      <p className="mb-2 text-sm text-mute">{cat.entries} معاملة · <span className="num font-semibold text-ink">{fmt(cat.totalMinor, shown, ctx.registry)}</span> ({filter.from} → {filter.to})</p>
      <Async q={q} rows={4}>{(q.data ?? []).length === 0 ? <EmptyState title="مفيش معاملات" /> : <ul className="divide-y divide-line" data-testid="drill-list">{q.data!.map((e) => <EntryItem key={e.entryId} e={e} ctx={ctx} shown={shown} />)}</ul>}</Async>
    </Sheet>
  );
}

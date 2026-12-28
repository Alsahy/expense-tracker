import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useTransactions } from '@/data/queries';
import type { TxFilters } from '@/data/optimistic';
import { summarize, type TxRow } from '@/data/summary';
import { Money } from '@/ui/money';
import { EmptyState, ErrorBox, LoadingBlock } from '@/ui/states';
import { TransactionList } from '@/ui/TransactionList';
import type { FormCtx } from './add/formLogic';
import { dayLabel, monthEnd, monthGrid, monthLabel, monthStart, shiftMonth, WEEKDAYS_AR } from './calendar';

const useDebounced = <T,>(v: T, ms = 250): T => { const [d, setD] = useState(v); useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; };

export function HistoryScreen({ ctx, onOpen }: { ctx: FormCtx; onOpen: (r: TxRow) => void }) {
  const [month, setMonth] = useState(ctx.today.slice(0, 7));
  const [day, setDay] = useState<string | null>(ctx.today);
  const [accountId, setAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [searchText, setSearch] = useState('');
  const search = useDebounced(searchText.trim());
  const searching = search.length > 0;

  // search looks through ALL dates; otherwise the visible month
  const filters: TxFilters = { ...(searching ? { search, limit: 200 } : { from: monthStart(month), to: monthEnd(month) }), ...(accountId ? { accountId } : {}), ...(categoryId ? { categoryId } : {}) };
  const q = useTransactions(filters);
  const excluded = useMemo(() => new Set(ctx.categories.filter((c) => c.excludeFromTotals).map((c) => c.id)), [ctx.categories]);

  const byDay = useMemo(() => { const m = new Map<string, TxRow[]>(); for (const r of q.data ?? []) m.set(r.occurredOn, [...(m.get(r.occurredOn) ?? []), r]); return m; }, [q.data]);
  const shown = searching || day === null ? [...byDay.keys()].sort().reverse() : [day];
  const catName = (id: string) => ctx.categories.find((c) => c.id === id)?.name ?? '';

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <select aria-label="فلترة بالمصدر" value={accountId} onChange={(e) => setAccountId(e.target.value)} className="h-12 rounded-xl border border-line bg-surface px-2">
          <option value="">كل المصادر</option>{ctx.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <select aria-label="فلترة بالفئة" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="h-12 rounded-xl border border-line bg-surface px-2">
          <option value="">كل الفئات</option>{ctx.categories.filter((c) => c.kind === 'expense').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          <optgroup label="دخل">{ctx.categories.filter((c) => c.kind === 'income').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
        </select>
      </div>
      <label className="relative block">
        <Search className="pointer-events-none absolute start-3 top-3.5 h-5 w-5 text-mute" aria-hidden="true" />
        <input type="search" aria-label="بحث في الملاحظات" placeholder="ابحث في الملاحظات (في كل الأيام)" value={searchText} onChange={(e) => setSearch(e.target.value)} className="h-12 w-full rounded-xl border border-line bg-surface ps-10 pe-3" />
      </label>

      {!searching && (
        <section aria-label="التقويم" className="rounded-3xl bg-surface p-3 ring-1 ring-line">
          <div className="mb-2 flex items-center justify-between">
            <button type="button" aria-label="الشهر اللي بعده" onClick={() => { setMonth(shiftMonth(month, 1)); setDay(null); }} className="grid h-11 w-11 place-items-center rounded-full hover:bg-raised"><ChevronRight className="h-6 w-6" /></button>
            <h2 className="text-lg font-bold" data-testid="month-label">{monthLabel(month)}</h2>
            <button type="button" aria-label="الشهر اللي قبله" onClick={() => { setMonth(shiftMonth(month, -1)); setDay(null); }} className="grid h-11 w-11 place-items-center rounded-full hover:bg-raised"><ChevronLeft className="h-6 w-6" /></button>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center" role="grid" aria-label={monthLabel(month)}>
            {WEEKDAYS_AR.map((w) => <div key={w} role="columnheader" className="py-1 text-xs font-semibold text-mute">{w}</div>)}
            {monthGrid(month).flat().map((d, i) => {
              if (!d) return <div key={i} role="gridcell" aria-hidden="true" />;
              const rows = byDay.get(d) ?? [];
              const s = summarize(rows, excluded);
              return (
                <button key={d} type="button" role="gridcell" aria-selected={day === d} aria-label={`${dayLabel(d, ctx.today)}${rows.length ? `، ${rows.length} معاملة` : ''}`} onClick={() => setDay(day === d ? null : d)}
                  className={`relative grid min-h-[48px] place-items-center rounded-xl text-sm font-semibold ${day === d ? 'bg-brand text-on-brand' : d === ctx.today ? 'ring-2 ring-brand' : 'hover:bg-raised'}`}>
                  <span className="num">{Number(d.slice(8))}</span>
                  {rows.length > 0 && <span className="absolute bottom-1 flex gap-0.5" aria-hidden="true">{s.expenseBaseMinor > 0 && <i className="h-1.5 w-1.5 rounded-full bg-expense" />}{s.incomeBaseMinor > 0 && <i className="h-1.5 w-1.5 rounded-full bg-income" />}{s.expenseBaseMinor === 0 && s.incomeBaseMinor === 0 && <i className="h-1.5 w-1.5 rounded-full bg-mute" />}</span>}
                </button>
              );
            })}
          </div>
          {day && <button type="button" onClick={() => setDay(null)} className="mt-2 min-h-[44px] w-full rounded-xl text-sm font-semibold text-brand">عرض الشهر كله</button>}
        </section>
      )}

      <section aria-label="نتائج" className="space-y-4">
        {q.isLoading ? <LoadingBlock label="جاري تحميل السجل" />
          : q.error && !q.data ? <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
          : shown.every((d) => !(byDay.get(d)?.length)) ? <EmptyState title={searching ? 'مفيش نتايج للبحث ده' : day ? `مفيش معاملات في ${dayLabel(day, ctx.today)}` : 'مفيش معاملات في الشهر ده'} hint={accountId || categoryId || searching ? 'جرّب تشيل الفلتر أو البحث.' : undefined} />
          : shown.filter((d) => byDay.get(d)?.length).map((d) => {
              const rows = byDay.get(d)!; const s = summarize(rows, excluded);
              return (
                <div key={d} className="space-y-2">
                  <h3 className="flex items-baseline justify-between text-sm font-bold text-mute"><span>{dayLabel(d, ctx.today)}</span>
                    <span className="flex gap-3 font-semibold">{s.incomeBaseMinor > 0 && <Money minor={s.incomeBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} signed className="text-income" />}{s.expenseBaseMinor > 0 && <Money minor={-s.expenseBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} className="text-expense" />}</span></h3>
                  <TransactionList rows={rows} ctx={ctx} onOpen={onOpen} />
                </div>
              );
            })}
        {categoryId && !searching && <p className="sr-only">فلتر الفئة: {catName(categoryId)}</p>}
      </section>
    </div>
  );
}

import { useMemo, useState } from 'react';
import { ChevronDown, TrendingDown, TrendingUp } from 'lucide-react';
import { formatRate } from '@expense/shared';
import { useTransactions } from '@/data/queries';
import { summarize, type TxRow } from '@/data/summary';
import { ACCOUNT_ICON, NamedIcon } from '@/ui/icons';
import { Money } from '@/ui/money';
import { EmptyState, ErrorBox, LoadingBlock } from '@/ui/states';
import { TransactionList } from '@/ui/TransactionList';
import { longDate } from './calendar';
import type { FormCtx } from './add/formLogic';
import { computeTotals } from './totals';

export function BalanceStrip({ ctx }: { ctx: FormCtx }) {
  return (
    <section aria-label="أرصدة المصادر">
      <ul className="-mx-4 flex snap-x gap-2 overflow-x-auto px-4 pb-2">
        {ctx.accounts.map((a) => {
          const foreign = a.currencyCode !== ctx.baseCurrency;
          const base = foreign ? ctx.rates.convert(a.balanceMinor, a.currencyCode, ctx.baseCurrency, ctx.registry) : undefined;
          return (
            <li key={a.id} className="min-w-[148px] shrink-0 snap-start rounded-2xl bg-surface p-3 shadow-sm ring-1 ring-line" data-testid="balance-card">
              <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-mute"><NamedIcon name={ACCOUNT_ICON[a.type] ?? 'wallet'} className="h-4 w-4" />{a.name}</div>
              <Money minor={a.balanceMinor} code={a.currencyCode} registry={ctx.registry} className={`text-lg font-bold ${a.balanceMinor < 0 ? 'text-expense' : ''}`} />
              {foreign && <div className="text-xs text-mute">{base !== undefined ? <>≈ <Money minor={base} code={ctx.baseCurrency} registry={ctx.registry} /></> : 'مفيش سعر صرف'}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function TotalCard({ ctx }: { ctx: FormCtx }) {
  const [open, setOpen] = useState(false);
  const t = useMemo(() => computeTotals(ctx.accounts, ctx.rates, ctx.baseCurrency, ctx.registry), [ctx]);
  const multi = t.byCurrency.length > 1;
  return (
    <section aria-label="الرصيد الإجمالي" className="rounded-3xl bg-brand p-4 text-on-brand shadow-fab">
      <p className="text-sm opacity-90">الرصيد الإجمالي ({ctx.registry.has(ctx.baseCurrency) ? ctx.registry.get(ctx.baseCurrency).nameAr : ctx.baseCurrency})</p>
      <p className="mt-1 text-3xl font-bold" data-testid="total-base"><Money minor={t.totalBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} /></p>
      {t.missing.length > 0 && <p className="mt-1 rounded-lg bg-black/20 px-2 py-1 text-sm" role="note">مش محسوب: {t.missing.join('، ')} (مفيش سعر صرف)</p>}
      {multi && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="mt-2 flex min-h-[44px] items-center gap-1 font-semibold underline underline-offset-4">
            تفصيل بكل عملة <ChevronDown className={`h-5 w-5 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
          {open && (
            <ul className="mt-1 divide-y divide-white/20 text-sm" data-testid="total-breakdown">
              {t.byCurrency.map((c) => (
                <li key={c.code} className="flex items-center justify-between gap-2 py-2">
                  <span><Money minor={c.balanceMinor} code={c.code} registry={ctx.registry} className="font-bold" />{c.code !== ctx.baseCurrency && c.rate && <span className="opacity-80"> × <span className="num">{formatRate(c.rate, 'latn')}</span></span>}</span>
                  <span>{c.baseMinor !== null ? <Money minor={c.baseMinor} code={ctx.baseCurrency} registry={ctx.registry} /> : '—'}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

export function HomeScreen({ ctx, onOpen, onAdd }: { ctx: FormCtx; onOpen: (r: TxRow) => void; onAdd: () => void }) {
  const q = useTransactions({ from: ctx.today, to: ctx.today });
  const excluded = useMemo(() => new Set(ctx.categories.filter((c) => c.excludeFromTotals).map((c) => c.id)), [ctx.categories]);
  const sum = useMemo(() => summarize(q.data ?? [], excluded), [q.data, excluded]);
  return (
    <div className="space-y-4">
      <p className="text-lg font-bold" data-testid="today-label">{longDate(ctx.today)}</p>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-surface p-3 ring-1 ring-line"><p className="flex items-center gap-1 text-sm font-semibold text-income"><TrendingUp className="h-4 w-4" aria-hidden="true" />دخل النهارده</p><Money minor={sum.incomeBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} className="text-xl font-bold" /></div>
        <div className="rounded-2xl bg-surface p-3 ring-1 ring-line"><p className="flex items-center gap-1 text-sm font-semibold text-expense"><TrendingDown className="h-4 w-4" aria-hidden="true" />مصروف النهارده</p><Money minor={sum.expenseBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} className="text-xl font-bold" /></div>
      </div>
      <BalanceStrip ctx={ctx} />
      <TotalCard ctx={ctx} />
      <section aria-label="معاملات النهارده" className="space-y-2">
        <h2 className="text-lg font-bold">معاملات النهارده {q.data && q.data.length > 0 && <span className="text-sm font-normal text-mute">({sum.count})</span>}</h2>
        {q.isLoading ? <LoadingBlock label="جاري تحميل معاملات النهارده" />
          : q.error && !q.data ? <ErrorBox error={q.error} onRetry={() => void q.refetch()} />
          : q.data && q.data.length === 0 ? <EmptyState title="مفيش معاملات النهارده" hint="سجّل أول مصروف أو دخل في أقل من 10 ثواني." action={<button type="button" onClick={onAdd} className="mt-2 min-h-[48px] rounded-2xl bg-brand px-6 font-bold text-on-brand">إضافة معاملة</button>} />
          : <TransactionList rows={q.data ?? []} ctx={ctx} onOpen={onOpen} />}
      </section>
    </div>
  );
}

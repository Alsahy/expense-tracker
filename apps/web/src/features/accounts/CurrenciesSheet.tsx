import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { formatRate, invertRate, normalizeRate, toAppError } from '@expense/shared';
import { Sheet } from '@/ui/Sheet';
import { useToast } from '@/ui/toast';
import { useServices } from '@/data/services';
import { useCurrencyList, useRateRows } from '@/data/queries';
import { useEnabledCurrencies, useSaveRate, useSetBaseCurrency, useSetCurrencyEnabled } from '@/data/accountsData';
import type { FormCtx } from '../add/formLogic';

export type RefreshFn = (currencies: string[], base: string, o?: { force?: boolean }) => Promise<unknown>;
const input = 'num h-12 min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 text-lg';

/** Currencies & exchange rates: base currency, which currencies are on, manual rates, automatic update. */
export function CurrenciesSheet({ ctx, refreshRates, onClose }: { ctx: FormCtx; refreshRates?: RefreshFn; onClose: () => void }) {
  const toast = useToast(); const qc = useQueryClient(); const { repos } = useServices();
  const list = useCurrencyList(); const enabledQ = useEnabledCurrencies(); const rates = useRateRows();
  const setEnabled = useSetCurrencyEnabled(); const setBase = useSetBaseCurrency(); const saveRate = useSaveRate();
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);
  const base = ctx.baseCurrency;

  // the base currency can only change while there are no transactions (every transaction stores its amount in the base currency)
  const anyTx = useQuery({ queryKey: ['anyTx'], queryFn: async () => (await repos.transactions.list({ limit: 1 })).length > 0, staleTime: 0 });
  const baseLocked = anyTx.data === true;

  const all = (list.data ?? ctx.registry.active()).filter((c) => c.isActive);
  const enabled = useMemo(() => new Set(enabledQ.data ?? ctx.registry.active().map((c) => c.code)), [enabledQ.data, ctx.registry]);
  enabled.add(base);
  const usedCcy = new Set(ctx.accounts.map((a) => a.currencyCode));

  const latest = (code: string) => {
    const rows = (rates.data ?? []).filter((r) => (r.from === code && r.to === base) || (r.from === base && r.to === code)).sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : -1));
    const r = rows[0];
    if (!r) return null;
    return { rate: r.from === code ? normalizeRate(r.rate) : invertRate(r.rate), date: r.effectiveDate, source: r.source };
  };

  const fail = (e: unknown) => setError(toAppError(e).messageAr);
  const toggle = (code: string, on: boolean) => { setError(null); setEnabled.mutate({ code, enabled: on }, { onError: fail }); };
  const changeBase = (code: string) => { setError(null); setBase.mutate(code, { onError: fail, onSuccess: () => toast.show({ text: 'اتغيّرت عملة الأساس', tone: 'success' }) }); };
  const saveOne = (code: string) => {
    const text = drafts[code]?.trim();
    if (!text) return;
    setError(null);
    saveRate.mutate({ from: code, to: base, rate: normalizeRate(text), source: 'manual' }, {
      onSuccess: () => { setDrafts((d) => { const n = { ...d }; delete n[code]; return n; }); toast.show({ text: `اتحفظ سعر ${code}`, tone: 'success' }); },
      onError: fail,
    });
  };
  const autoUpdate = async () => {
    if (!refreshRates) return;
    setRefreshing(true); setError(null);
    try {
      const codes = [...enabled].filter((c) => c !== base);
      await refreshRates(codes, base, { force: true });
      await qc.invalidateQueries({ queryKey: ['rates'] });
      toast.show({ text: 'اتحدّثت أسعار الصرف', tone: 'success' });
    } catch (e) { fail(e); } finally { setRefreshing(false); }
  };

  return (
    <Sheet title="العملات وأسعار الصرف" onClose={onClose} testId="currencies-sheet">
      <div className="space-y-5">
        <section aria-label="عملة الأساس">
          <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">عملة الأساس (اللي كل الإجماليات بتتحسب بيها)</span>
            <select aria-label="عملة الأساس" value={base} disabled={baseLocked || setBase.isPending} onChange={(e) => changeBase(e.target.value)} className="h-12 w-full rounded-xl border border-line bg-bg px-3 text-lg disabled:opacity-60">
              {all.filter((c) => enabled.has(c.code)).map((c) => <option key={c.code} value={c.code}>{c.nameAr} ({c.code})</option>)}
            </select></label>
          <p className="mt-1 text-sm text-mute" data-testid="base-note">{baseLocked ? 'عملة الأساس مقفولة بعد أول معاملة، لأن كل معاملة بتتسجّل بقيمتها بعملة الأساس.' : 'تقدر تغيّرها دلوقتي بس: بعد أول معاملة هتتقفل.'}</p>
        </section>

        <section aria-label="أسعار الصرف">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-mute">أسعار الصرف مقابل {base}</h3>
            {refreshRates && <button type="button" onClick={autoUpdate} disabled={refreshing} className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-ink px-3 font-semibold text-bg disabled:opacity-60">
              <RefreshCw className={`h-5 w-5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />{refreshing ? 'بيتحدّث…' : 'تحديث تلقائي'}</button>}
          </div>
          <ul className="space-y-2">
            {[...enabled].filter((c) => c !== base).sort().map((c) => {
              const cur = latest(c);
              return (
                <li key={c} className="rounded-2xl bg-raised p-3" data-testid={`rate-${c}`}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-bold">1 <span className="num">{c}</span> =</span>
                    <span className="num font-bold" data-testid={`rate-value-${c}`}>{cur ? <>{formatRate(cur.rate, 'latn')} {base}</> : <span className="text-expense">مفيش سعر</span>}</span>
                  </div>
                  <p className="text-xs text-mute" data-testid={`rate-date-${c}`}>{cur ? `آخر تحديث: ${cur.date} (${cur.source === 'manual' ? 'يدوي' : 'تلقائي'})` : 'ادخل السعر يدويًا أو اضغط تحديث تلقائي'}</p>
                  <div className="mt-2 flex gap-2">
                    <input aria-label={`سعر ${c}`} inputMode="decimal" value={drafts[c] ?? ''} onChange={(e) => setDrafts((d) => ({ ...d, [c]: e.target.value }))} placeholder={cur ? formatRate(cur.rate, 'latn') : '0.00'} className={input} />
                    <button type="button" aria-label={`حفظ سعر ${c}`} disabled={!drafts[c]?.trim() || saveRate.isPending} onClick={() => saveOne(c)} className="min-h-[48px] rounded-xl bg-brand px-4 font-bold text-on-brand disabled:opacity-40">حفظ</button>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-mute">تعديل السعر مبيغيّرش المعاملات القديمة: كل معاملة محتفظة بسعرها وقت التسجيل. الأسعار التلقائية: <a className="underline" href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">Rates By Exchange Rate API</a>.</p>
        </section>

        <section aria-label="العملات المفعّلة">
          <h3 className="mb-1 text-sm font-semibold text-mute">العملات المتاحة للاختيار</h3>
          <ul className="divide-y divide-line rounded-2xl bg-raised">
            {all.map((c) => {
              const on = enabled.has(c.code); const locked = c.code === base || usedCcy.has(c.code);
              return (
                <li key={c.code}><label className="flex min-h-[48px] items-center gap-3 px-3">
                  <input type="checkbox" className="h-5 w-5" checked={on} disabled={locked && on} aria-label={`تفعيل ${c.nameAr}`} onChange={(e) => toggle(c.code, e.target.checked)} />
                  <span className="flex-1">{c.nameAr} <span className="num text-mute">{c.code}</span></span>
                  {c.code === base && <span className="rounded-full bg-brand/15 px-2 text-xs font-bold text-brand">الأساس</span>}
                  {c.code !== base && usedCcy.has(c.code) && <span className="text-xs text-mute">مستخدمة</span>}
                </label></li>
              );
            })}
          </ul>
        </section>

        {error && <p role="alert" className="rounded-xl bg-expense/10 p-2 text-sm font-semibold text-expense">{error}</p>}
      </div>
    </Sheet>
  );
}

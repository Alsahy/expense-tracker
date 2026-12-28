import { useState } from 'react';
import { fromMinor, toAppError } from '@expense/shared';
import { Sheet } from '@/ui/Sheet';
import { useToast } from '@/ui/toast';
import { useSetBudget } from '@/data/analyticsData';
import type { BudgetRow } from '@/api/repositories';
import type { FormCtx } from '../add/formLogic';
import { parseSigned } from '../accounts/accountsLogic';

/** monthly budget of one category, in the BASE currency */
export function BudgetSheet({ ctx, existing, onClose }: { ctx: FormCtx; existing?: BudgetRow; onClose: () => void }) {
  const toast = useToast(); const save = useSetBudget();
  const digits = ctx.registry.digits(ctx.baseCurrency);
  const cats = ctx.categories.filter((c) => c.kind === 'expense' && !c.excludeFromTotals);
  const [categoryId, setCategoryId] = useState(existing?.categoryId ?? '');
  const [amount, setAmount] = useState(existing ? fromMinor(existing.budgetMinor, digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : '');
  const [alertPct, setAlertPct] = useState(existing?.alertPct ?? 80);
  const [error, setError] = useState<string | null>(null);

  const done = (text: string) => () => { toast.show({ text, tone: 'success' }); onClose(); };
  const fail = (e: unknown) => setError(toAppError(e).messageAr);
  const submit = () => {
    const minor = parseSigned(amount, digits);
    if (!categoryId) { setError('اختار الفئة'); return; }
    if (minor === null || minor <= 0) { setError('اكتب مبلغ أكبر من صفر'); return; }
    save.mutate({ categoryId, amountMinor: minor, alertPct }, { onSuccess: done('اتحفظت الميزانية'), onError: fail });
  };
  const remove = () => save.mutate({ categoryId, amountMinor: null }, { onSuccess: done('اتشالت الميزانية'), onError: fail });

  return (
    <Sheet title={existing ? `ميزانية ${existing.name}` : 'ميزانية شهرية لفئة'} onClose={onClose} testId="budget-sheet"
      footer={<button type="button" onClick={submit} disabled={save.isPending} className="mb-3 min-h-[56px] w-full rounded-2xl bg-brand text-lg font-bold text-on-brand disabled:opacity-50">حفظ الميزانية</button>}>
      <div className="space-y-4">
        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">الفئة</span>
          <select aria-label="فئة الميزانية" value={categoryId} disabled={!!existing} onChange={(e) => setCategoryId(e.target.value)} className="h-12 w-full rounded-xl border border-line bg-bg px-3 text-lg disabled:opacity-60">
            <option value="">اختار فئة…</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></label>
        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">الحد الشهري ({ctx.baseCurrency})</span>
          <input aria-label="الحد الشهري" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" className="num h-14 w-full rounded-xl border border-line bg-bg px-3 text-2xl" /></label>
        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">نبّهني لما أوصل لـ</span>
          <select aria-label="نسبة التنبيه" value={alertPct} onChange={(e) => setAlertPct(Number(e.target.value))} className="h-12 w-full rounded-xl border border-line bg-bg px-3 text-lg">
            {[50, 70, 80, 90].map((p) => <option key={p} value={p}>{p}% من الميزانية</option>)}</select></label>
        <p className="text-sm text-mute">الميزانية بعملة الأساس وبتتحسب على كل مصاريف الفئة في الشهر (من كل المصادر والعملات بسعر يوم كل معاملة).</p>
        {error && <p role="alert" className="rounded-xl bg-expense/10 p-2 text-sm font-semibold text-expense">{error}</p>}
        {existing && <button type="button" onClick={remove} disabled={save.isPending} className="min-h-[48px] w-full rounded-xl text-expense ring-1 ring-expense/40">إزالة الميزانية</button>}
      </div>
    </Sheet>
  );
}

import { useState } from 'react';
import { toAppError } from '@expense/shared';
import { Sheet } from '@/ui/Sheet';
import { Money } from '@/ui/money';
import { useToast } from '@/ui/toast';
import { useReconcile, type ManagedAccount } from '@/data/accountsData';
import type { FormCtx } from '../add/formLogic';
import { parseSigned, reconcileDelta } from './accountsLogic';

/** "تسوية رصيد": type the REAL balance (in the source's own currency); the system books the difference as an adjustment. */
export function ReconcileSheet({ ctx, account, onClose }: { ctx: FormCtx; account: ManagedAccount; onClose: () => void }) {
  const toast = useToast();
  const rec = useReconcile();
  const digits = ctx.registry.digits(account.currencyCode);
  const [actual, setActual] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const actualMinor = actual.trim() === '' ? null : parseSigned(actual, digits);
  const delta = actualMinor === null ? null : reconcileDelta(actualMinor, account.balanceMinor);

  const submit = () => {
    if (actualMinor === null) { setError('اكتب الرصيد الفعلي (رقم)'); return; }
    if (delta === 0) { setError('الرصيد مظبوط أصلًا، مفيش فرق يتسجّل'); return; }
    rec.mutate({ accountId: account.id, actualMinor, ...(note.trim() ? { note: note.trim() } : {}), date: ctx.today }, {
      onSuccess: () => { toast.show({ text: 'اتسجّلت تسوية الرصيد', tone: 'success' }); onClose(); },
      onError: (e) => setError(toAppError(e).messageAr),
    });
  };

  return (
    <Sheet title={`تسوية رصيد ${account.name}`} onClose={onClose} testId="reconcile-sheet"
      footer={<button type="button" onClick={submit} disabled={rec.isPending} className="mb-3 min-h-[56px] w-full rounded-2xl bg-brand text-lg font-bold text-on-brand disabled:opacity-50">تسجيل التسوية</button>}>
      <div className="space-y-4">
        <p className="rounded-2xl bg-raised p-3">الرصيد المحسوب في النظام: <Money minor={account.balanceMinor} code={account.currencyCode} registry={ctx.registry} className="font-bold" /></p>
        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">الرصيد الفعلي ({ctx.registry.has(account.currencyCode) ? ctx.registry.get(account.currencyCode).nameAr : account.currencyCode})</span>
          <input aria-label="الرصيد الفعلي" inputMode="decimal" autoFocus value={actual} onChange={(e) => { setActual(e.target.value); setError(null); }} className="num h-14 w-full rounded-xl border border-line bg-bg px-3 text-2xl" placeholder="0" /></label>
        {delta !== null && delta !== 0 && (
          <p data-testid="reconcile-delta" role="status" className={`rounded-2xl p-3 font-semibold ${delta > 0 ? 'bg-income/15 text-income' : 'bg-expense/15 text-expense'}`}>
            هيتسجّل {delta > 0 ? 'دخل تسوية' : 'مصروف تسوية'} بقيمة <Money minor={Math.abs(delta)} code={account.currencyCode} registry={ctx.registry} />
          </p>
        )}
        {delta === 0 && <p role="status" className="rounded-2xl bg-raised p-3 font-semibold">الرصيد مظبوط ✓ مفيش فرق.</p>}
        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">ملاحظة (اختياري)</span>
          <input aria-label="ملاحظة التسوية" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="مثال: فرق عدّ الدرج" className="h-12 w-full rounded-xl border border-line bg-bg px-3 text-lg" /></label>
        {error && <p role="alert" className="rounded-xl bg-expense/10 p-2 text-sm font-semibold text-expense">{error}</p>}
      </div>
    </Sheet>
  );
}

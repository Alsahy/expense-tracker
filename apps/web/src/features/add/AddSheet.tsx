import { useRemoteEdit } from '@/sync/useRemoteEdit';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Plus, Split, Trash2, X } from 'lucide-react';
import { formatRate, fromMinor, normalizeRate, type UpdateTransactionPatch } from '@expense/shared';
import { Sheet } from '@/ui/Sheet';
import { Money, fmt } from '@/ui/money';
import { useActions } from '@/data/actions';
import { useServices } from '@/data/services';
import type { TxRow } from '@/data/summary';
import { loadPrefs } from '../prefs';
import { AccountPicker, AmountPad, CategoryGrid, SegmentedKind } from './parts';
import { buildSubmission, dateChips, derive, initialState, isPlanned, kindCategories, padInput, switchKind, type FormCtx, type FormState, type Kind, type PadKey } from './formLogic';

export interface AddSheetProps {
  ctx: FormCtx; onClose: () => void; editing?: TxRow;
  /** open directly as a transfer / income / expense, optionally from a given source (used by the Accounts screen) */
  initial?: { kind?: Kind; accountId?: string };
}

/** how far below zero the paying source would end up (0 = no warning). A warning, never a block. */
export function overdraftMinor(balanceMinor: number, outMinor: number | null, feeMinor: number | null): number {
  if (outMinor === null) return 0;
  const after = balanceMinor - outMinor - (feeMinor ?? 0);
  return after < 0 && outMinor + (feeMinor ?? 0) > 0 ? -after : 0;
}
type Field = 'amount' | 'toAmount';

const plain = (minor: number, digits: number) => fromMinor(minor, digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');   // 45.00 -> 45 (easier to edit)

function stateFromRow(row: TxRow, ctx: FormCtx): FormState {
  const d = ctx.registry.digits(row.currencyCode);
  const toCcy = ctx.accounts.find((a) => a.id === row.toAccountId)?.currencyCode;
  return {
    kind: row.kind, amountText: plain(row.amountMinor, d), accountId: row.accountId, toAccountId: row.toAccountId,
    toAmountText: row.toAmountMinor !== null && toCcy ? plain(row.toAmountMinor, ctx.registry.digits(toCcy)) : '',
    feeText: row.feeMinor ? plain(row.feeMinor, d) : '', categoryId: row.categoryId, occurredOn: row.occurredOn, note: row.note ?? '',
    rateText: row.currencyCode !== ctx.baseCurrency ? normalizeRate(row.fxRateToBase) : '', split: false, parts: [],
  };
}

const TEXT_TARGET = 'input,textarea,select';
const KIND_LABEL: Record<Kind, string> = { expense: 'المصروف', income: 'الدخل', transfer: 'التحويل' };

export function AddSheet({ ctx, onClose, editing, initial }: AddSheetProps) {
  const { newId } = useServices();
  const actions = useActions();
  const isEdit = !!editing;
  const remoteEdited = useRemoteEdit(editing);
  const isSplitRow = !!editing?.groupId;
  const [s, setS] = useState<FormState>(() => (editing ? stateFromRow(editing, ctx) : (() => {
    const st = initialState(ctx, initial?.kind ?? 'expense', loadPrefs());
    if (!initial?.accountId || !ctx.accounts.some((a) => a.id === initial.accountId)) return st;
    const toAccountId = st.toAccountId === initial.accountId ? (ctx.accounts.find((a) => a.id !== initial.accountId)?.id ?? null) : st.toAccountId;
    return { ...st, accountId: initial.accountId, toAccountId };
  })()));
  const [field, setField] = useState<Field>('amount');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rateOpen, setRateOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const noteRef = useRef<HTMLInputElement>(null);
  const partsRef = useRef<HTMLDivElement>(null);
  const originalRate = useRef(editing && editing.currencyCode !== ctx.baseCurrency ? normalizeRate(editing.fxRateToBase) : '');

  const d = useMemo(() => derive(s, ctx), [s, ctx]);
  const partCount = s.parts.length;
  useEffect(() => { if (partCount > 0) partsRef.current?.scrollIntoView({ block: 'nearest' }); }, [partCount]);
  const cats = useMemo(() => kindCategories(ctx.categories, s.kind), [ctx.categories, s.kind]);
  const patch = (p: Partial<FormState>) => { setS((x) => ({ ...x, ...p })); setErrors({}); };

  const activeDigits = field === 'toAmount' ? d.toDigits : d.digits;
  const onPad = (k: PadKey) => {
    if (field === 'toAmount') patch({ toAmountText: padInput(s.toAmountText, k, d.toDigits) });
    else patch({ amountText: padInput(s.amountText, k, d.digits) });
  };

  // ------------------------------------------------------------------ save ---
  const save = (again = false) => {
    if (isEdit && editing) return saveEdit(editing);
    const sub = buildSubmission(s, ctx, newId);
    if (!sub.ok) { setErrors(sub.errors); return; }
    actions.create({ submission: sub, ctx });
    if (again) { setS((x) => ({ ...x, amountText: '', toAmountText: '', feeText: '', note: '', rateText: '', split: false, parts: [] })); setField('amount'); setErrors({}); }
    else onClose();
  };

  function saveEdit(row: TxRow) {
    const e: Record<string, string> = {};
    if (!isSplitRow) {
      if (d.amountMinor === null) e.amount = 'اكتب المبلغ';
      if (d.rateMissing) e.rate = `مفيش سعر صرف ${d.currencyCode} ← ${ctx.baseCurrency}. اكتب السعر يدويًا.`;
      if (s.kind === 'transfer') {
        if (d.crossCurrency && d.toAmountMinor === null) e.toAmount = 'اكتب المبلغ اللي وصل فعليًا';
        if (s.toAccountId === s.accountId) e.toAccount = 'مينفعش تحوّل لنفس المصدر. اختار مصدر تاني.';
      }
    }
    if (Object.keys(e).length) { setErrors(e); return; }
    const p: UpdateTransactionPatch = {};
    const note = s.note.trim() === '' ? null : s.note.trim();
    if (s.occurredOn !== row.occurredOn) p.occurredOn = s.occurredOn;
    if (note !== row.note) p.note = note;
    if (s.categoryId !== row.categoryId && row.kind !== 'transfer') p.categoryId = s.categoryId;
    if (!isSplitRow) {
      if (d.amountMinor !== row.amountMinor) p.amountMinor = d.amountMinor!;
      if (s.accountId !== row.accountId) p.accountId = s.accountId!;
      if (row.kind === 'transfer') {
        if (s.toAccountId !== row.toAccountId) p.toAccountId = s.toAccountId;
        if (d.toAmountMinor !== row.toAmountMinor) p.toAmountMinor = d.toAmountMinor;
        if ((d.feeMinor ?? 0) !== row.feeMinor) p.feeMinor = d.feeMinor ?? 0;
      }
      if (d.foreign && d.rate && s.rateText.trim() !== '' && s.rateText.trim() !== originalRate.current) p.fxRateToBase = d.rate;
    }
    if (Object.keys(p).length === 0) { onClose(); return; }
    const baseUpdate: Partial<TxRow> = {
      ...(p.occurredOn !== undefined ? { occurredOn: p.occurredOn } : {}), ...(p.note !== undefined ? { note: p.note } : {}),
      ...(p.categoryId !== undefined ? { categoryId: p.categoryId } : {}),
      ...(p.amountMinor !== undefined ? { amountMinor: p.amountMinor, amountBaseMinor: d.baseMinor ?? row.amountBaseMinor } : {}),
      ...(p.accountId !== undefined && d.account ? { accountId: p.accountId, currencyCode: d.account.currencyCode } : {}),
      ...(p.toAccountId !== undefined ? { toAccountId: p.toAccountId } : {}), ...(p.toAmountMinor !== undefined ? { toAmountMinor: p.toAmountMinor } : {}),
      ...(p.feeMinor !== undefined ? { feeMinor: p.feeMinor } : {}), ...(p.fxRateToBase !== undefined ? { fxRateToBase: p.fxRateToBase as string } : {}),
    };
    actions.update({ row, patch: p, today: ctx.today, baseUpdate });   // split rows: the mutation updates the whole group
    onClose();
  }

  const doDelete = () => { if (editing) { actions.remove(editing, ctx.today); onClose(); } };

  // -------------------------------------------------------------- keyboard ---
  const onKeyDown = (ev: KeyboardEvent<HTMLDivElement>) => {
    const t = ev.target as HTMLElement;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === 'Enter' && !t.closest('button,textarea,select')) { ev.preventDefault(); save(); return; }
    if (t.closest(TEXT_TARGET) || isSplitRow) return;
    if (/^[0-9]$/.test(ev.key)) { ev.preventDefault(); onPad(ev.key as PadKey); }
    else if (ev.key === '.' || ev.key === ',' || ev.key === '٫') { ev.preventDefault(); onPad('.'); }
    else if (ev.key === 'Backspace') { ev.preventDefault(); onPad('back'); }
    else if (ev.key === 'Delete') { ev.preventDefault(); onPad('clear'); }
  };

  // ----------------------------------------------------------------- split ---
  const usedIds = [s.accountId, ...s.parts.map((p) => p.accountId)];
  const freeAccount = ctx.accounts.find((a) => !usedIds.includes(a.id));
  const addPart = () => freeAccount && patch({ split: true, parts: [...s.parts, { accountId: freeAccount.id, amountText: '' }] });
  const setPart = (i: number, p: Partial<{ accountId: string | null; amountText: string }>) => patch({ parts: s.parts.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const toggleSplit = () => (s.split ? patch({ split: false, parts: [] }) : addPart());

  const planned = isPlanned(s.occurredOn, ctx.today);
  const tone = s.kind === 'expense' ? 'text-expense' : s.kind === 'income' ? 'text-income' : 'text-brand';
  const saveLabel = isEdit ? 'حفظ التعديل' : `حفظ ${KIND_LABEL[s.kind]}`;
  const err = (k: string) => errors[k] && <p role="alert" className="mt-1 text-sm font-medium text-expense">{errors[k]}</p>;

  const headerNode = (
    <div className="space-y-2">
            {!isEdit && <SegmentedKind value={s.kind} onChange={(k) => { setS((x) => switchKind(x, ctx, k, loadPrefs())); setField('amount'); setErrors({}); }} />}
            {remoteEdited && <p role="status" data-testid="remote-edit-banner" className="rounded-xl bg-amber-500/15 p-3 text-sm font-medium">المعاملة دي اتعدّلت من جهاز تاني دلوقتي. لو حفظت، تعديلك هو اللي هيتطبّق (آخر تعديل بيكسب).</p>}
            {isEdit && <p className="text-center text-sm font-semibold text-mute">{editing!.kind === 'transfer' ? 'تحويل' : editing!.kind === 'income' ? 'دخل' : 'مصروف'}{isSplitRow ? ' · مقسّم على أكتر من مصدر' : ''}</p>}
      {!isSplitRow && (
                  <div>
                    <button type="button" onClick={() => setField('amount')} aria-label="المبلغ" aria-pressed={field === 'amount'}
                      className={`flex w-full items-baseline justify-center gap-2 rounded-2xl p-3 ${s.kind === 'transfer' && d.crossCurrency ? (field === 'amount' ? 'bg-raised ring-2 ring-brand' : 'bg-raised/60') : ''}`}>
                      {s.kind === 'transfer' && d.crossCurrency && <span className="text-sm text-mute">الخارج</span>}
                      <span data-testid="amount-display" className={`num text-5xl font-bold ${s.amountText ? tone : 'text-mute/60'}`}>{s.amountText || '0'}</span>
                      <span data-testid="currency-symbol" className="text-2xl font-semibold text-mute">{d.symbol}</span>
                    </button>
                    {err('amount')}
                    {s.kind === 'transfer' && d.crossCurrency && (
                      <>
                        <button type="button" onClick={() => setField('toAmount')} aria-label="المبلغ الداخل" aria-pressed={field === 'toAmount'}
                          className={`mt-1 flex w-full items-baseline justify-center gap-2 rounded-2xl p-3 ${field === 'toAmount' ? 'bg-raised ring-2 ring-brand' : 'bg-raised/60'}`}>
                          <span className="text-sm text-mute">الداخل</span>
                          <span data-testid="to-amount-display" className="num text-4xl font-bold text-brand">{s.toAmountText || '0'}</span>
                          <span className="text-xl font-semibold text-mute">{d.toSymbol}</span>
                        </button>
                        {err('toAmount')}
                        {d.transferRate && <p data-testid="effective-rate" className="mt-1 text-center text-sm text-mute">السعر الفعلي: 1 {d.symbol} = <span className="num">{formatRate(d.transferRate, 'latn')}</span> {d.toSymbol}</p>}
                      </>
                    )}
                    {/* base-currency equivalent + manual rate */}
                    {d.foreign && s.kind !== 'transfer' && (
                      <div className="mt-1 text-center text-sm text-mute">
                        {d.baseMinor !== null && <p data-testid="base-equivalent">≈ <Money minor={d.baseMinor} code={ctx.baseCurrency} registry={ctx.registry} className="font-semibold text-ink" />{d.rate && <> · السعر <span className="num">{formatRate(d.rate, 'latn')}</span>{d.rateIsManual && ' (يدوي)'}</>}</p>}
                        <button type="button" onClick={() => setRateOpen((v) => !v)} className="min-h-[44px] px-3 font-semibold text-brand underline underline-offset-4">تعديل سعر الصرف</button>
                      </div>
                    )}
                    {(rateOpen || d.rateMissing) && d.foreign && s.kind !== 'transfer' && (
                      <label className="mt-1 flex items-center gap-2 text-sm">
                        <span className="shrink-0">1 {d.symbol} =</span>
                        <input inputMode="decimal" aria-label="سعر الصرف" value={s.rateText} onChange={(e) => patch({ rateText: e.target.value })} placeholder={d.rateLookup ? formatRate(d.rateLookup, 'latn') : 'اكتب السعر'}
                          className="num h-12 min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 text-lg" />
                        <span className="shrink-0">{ctx.registry.has(ctx.baseCurrency) ? ctx.registry.get(ctx.baseCurrency).symbol : ctx.baseCurrency}</span>
                      </label>
                    )}
                    {err('rate')}
                  </div>
      )}
    </div>
  );

  return (
    <Sheet title={isEdit ? 'تعديل المعاملة' : 'إضافة معاملة'} onClose={onClose} header={headerNode} onKeyDown={onKeyDown} testId="add-sheet"
      footer={confirmDelete ? (
        <div className="space-y-2" role="alertdialog" aria-label="تأكيد الحذف">
          <p className="text-center font-semibold">{isSplitRow ? 'هتتحذف المعاملة كلها بكل أجزائها. متأكد؟' : 'متأكد إنك عايز تحذف المعاملة دي؟'}</p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={doDelete} className="min-h-[52px] rounded-2xl bg-expense text-lg font-bold text-white dark:text-black">تأكيد الحذف</button>
            <button type="button" autoFocus onClick={() => setConfirmDelete(false)} className="min-h-[52px] rounded-2xl bg-raised text-lg font-semibold">إلغاء</button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <button type="button" onClick={() => save()} className="min-h-[56px] flex-1 rounded-2xl bg-brand text-lg font-bold text-on-brand shadow-fab">{saveLabel}</button>
          {isEdit
            ? <button type="button" onClick={() => setConfirmDelete(true)} aria-label="حذف المعاملة" className="grid min-h-[56px] w-14 place-items-center rounded-2xl border-2 border-expense text-expense"><Trash2 className="h-6 w-6" /></button>
            : <button type="button" onClick={() => save(true)} className="min-h-[56px] rounded-2xl bg-raised px-4 text-sm font-semibold">حفظ وإضافة تانية</button>}
        </div>
      )}>
      <div className="space-y-4">

        {isSplitRow ? (
          <p className="rounded-2xl bg-raised p-3 text-sm">المعاملة دي متقسمة على أكتر من مصدر. تقدر تعدّل التاريخ والفئة والملاحظة لكل أجزائها. لتغيير المبالغ احذفها وسجّلها من جديد.</p>
        ) : (
          <>

            <AmountPad onKey={onPad} allowDecimal={activeDigits > 0} />
          </>
        )}

        {/* ---- category */}
        {s.kind !== 'transfer' && <section><h3 className="mb-2 text-sm font-semibold text-mute">الفئة</h3><CategoryGrid cats={cats} value={s.categoryId} onChange={(id) => patch({ categoryId: id })} />{err('category')}</section>}

        {/* ---- source(s) */}
        {!isSplitRow && (
          <section>
            <h3 className="mb-2 text-sm font-semibold text-mute">{s.kind === 'transfer' ? 'من' : s.split ? 'المصدر الرئيسي' : 'المصدر'}</h3>
            <AccountPicker accounts={ctx.accounts} value={s.accountId} onChange={(id) => patch({ accountId: id, ...(s.toAccountId === id ? { toAccountId: ctx.accounts.find((a) => a.id !== id)?.id ?? null } : {}), toAmountText: '' })} ctx={ctx} label="المصدر" />
            {err('account')}
            {!isEdit && !s.split && s.kind !== 'income' && d.account && overdraftMinor(d.account.balanceMinor, d.amountMinor, s.kind === 'transfer' ? d.feeMinor : null) > 0 && (
              <p role="note" data-testid="overdraft-warning" className="mt-2 rounded-xl bg-amber-500/15 p-2 text-sm font-medium text-amber-700 dark:text-amber-300">
                تنبيه: المبلغ أكبر من رصيد {d.account.name} (هيبقى الرصيد <Money minor={d.account.balanceMinor - (d.amountMinor ?? 0) - (s.kind === 'transfer' ? d.feeMinor ?? 0 : 0)} code={d.account.currencyCode} registry={ctx.registry} />). تقدر تحفظ عادي.
              </p>
            )}
            {s.split && d.parts[0] && (
              <p data-testid="split-remainder" className="mt-2 rounded-xl bg-raised p-2 text-sm">الباقي من {d.account?.name}: <Money minor={d.remainderMinor !== null && d.remainderMinor > 0 ? d.remainderMinor : 0} code={d.currencyCode ?? ctx.baseCurrency} registry={ctx.registry} className="font-bold" /></p>
            )}
          </section>
        )}

        {s.kind === 'transfer' && !isSplitRow && (
          <section>
            <h3 className="mb-2 text-sm font-semibold text-mute">إلى</h3>
            <AccountPicker accounts={ctx.accounts} value={s.toAccountId} onChange={(id) => patch({ toAccountId: id, toAmountText: '' })} ctx={ctx} label="المصدر المستلم" exclude={[s.accountId]} />
            {err('toAccount')}
            <label className="mt-3 flex items-center gap-2 text-sm"><span className="shrink-0 font-semibold text-mute">عمولة (اختياري)</span>
              <input inputMode="decimal" aria-label="عمولة التحويل" value={s.feeText} onChange={(e) => patch({ feeText: e.target.value })} placeholder="0" className="num h-12 min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 text-lg" />
              <span className="shrink-0 text-mute">{d.symbol}</span></label>
            {err('fee')}
          </section>
        )}

        {/* ---- split */}
        {s.kind !== 'transfer' && !isEdit && (
          <section>
            <button type="button" aria-pressed={s.split} onClick={toggleSplit} disabled={!s.split && !freeAccount}
              className={`flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed font-semibold ${s.split ? 'border-brand text-brand' : 'border-line text-mute'} disabled:opacity-40`}>
              <Split className="h-5 w-5" aria-hidden="true" />{s.split ? 'إلغاء التقسيم' : 'تقسيم على أكتر من مصدر'}
            </button>
            {s.split && (
              <div ref={partsRef} className="mt-2 space-y-2 scroll-mb-24" data-testid="split-parts">
                {s.parts.map((p, i) => {
                  const a = ctx.accounts.find((x) => x.id === p.accountId);
                  return (
                    <div key={i} className="flex items-center gap-2">
                      <select aria-label={`مصدر الجزء ${i + 2}`} value={p.accountId ?? ''} onChange={(e) => setPart(i, { accountId: e.target.value })} className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-bg px-2">
                        {ctx.accounts.filter((x) => x.id === p.accountId || !usedIds.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name} · {fmt(x.balanceMinor, x.currencyCode, ctx.registry)}</option>)}
                      </select>
                      <input inputMode="decimal" aria-label={`مبلغ الجزء ${i + 2}`} value={p.amountText} onChange={(e) => setPart(i, { amountText: e.target.value })} placeholder="0" className="num h-12 w-28 rounded-xl border border-line bg-bg px-3 text-lg" />
                      <span className="w-8 text-center text-mute">{a && ctx.registry.has(a.currencyCode) ? ctx.registry.get(a.currencyCode).symbol : ''}</span>
                      <button type="button" aria-label={`حذف الجزء ${i + 2}`} onClick={() => patch({ parts: s.parts.filter((_, j) => j !== i), split: s.parts.length > 1 })} className="grid h-11 w-11 place-items-center rounded-full text-mute hover:bg-raised"><X className="h-5 w-5" /></button>
                    </div>
                  );
                })}
                {freeAccount && <button type="button" onClick={addPart} className="flex min-h-[44px] items-center gap-1 px-2 font-semibold text-brand"><Plus className="h-5 w-5" aria-hidden="true" />أضف مصدر آخر</button>}
                {err('split')}{d.splitError && !errors.split && <p className="text-sm text-warn">{d.splitError}</p>}
              </div>
            )}
          </section>
        )}

        {/* ---- date + note */}
        <section>
          <h3 className="mb-2 text-sm font-semibold text-mute">التاريخ</h3>
          <div className="flex flex-wrap items-center gap-2">
            {dateChips(ctx.today).map((c) => (
              <button key={c.value} type="button" aria-pressed={s.occurredOn === c.value} onClick={() => patch({ occurredOn: c.value })}
                className={`min-h-[44px] rounded-full px-4 text-sm font-semibold ${s.occurredOn === c.value ? 'bg-brand text-on-brand' : 'bg-raised'}`}>{c.label}</button>
            ))}
            <input type="date" aria-label="التاريخ" value={s.occurredOn} onChange={(e) => e.target.value && patch({ occurredOn: e.target.value })} className="num h-11 rounded-xl border border-line bg-bg px-2" />
          </div>
          {err('date')}
          {planned && <p className="mt-1 text-sm text-warn">معاملة مخططة: مش هتأثر على الرصيد لحد يومها.</p>}
        </section>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold text-mute">ملاحظة (اختياري)</span>
          <input ref={noteRef} value={s.note} maxLength={2000} onChange={(e) => patch({ note: e.target.value })} placeholder="مثلًا: غدا مع الشباب" className="h-12 w-full rounded-xl border border-line bg-bg px-3" />
        </label>
        {errors.form && <p role="alert" className="text-sm font-medium text-expense">{errors.form}</p>}
      </div>
    </Sheet>
  );
}

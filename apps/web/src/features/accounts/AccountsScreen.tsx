import { useMemo, useState } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowLeftRight, ChevronDown, ChevronUp, Coins, GripVertical, Pencil, Plus, Scale } from 'lucide-react';
import { toAppError } from '@expense/shared';
import { NamedIcon, ACCOUNT_ICON } from '@/ui/icons';
import { Donut } from '@/ui/Donut';
import { Money, fmt } from '@/ui/money';
import { EmptyState, ErrorBox, LoadingBlock } from '@/ui/states';
import { useToast } from '@/ui/toast';
import { useAccountTypes, useManagedAccounts, useReorderAccounts, type ManagedAccount } from '@/data/accountsData';
import { AddSheet } from '../add/AddSheet';
import type { FormCtx } from '../add/formLogic';
import { computeTotals } from '../totals';
import { AccountSheet } from './AccountSheet';
import { CurrenciesSheet, type RefreshFn } from './CurrenciesSheet';
import { ReconcileSheet } from './ReconcileSheet';
import { colorFor, donutData, typeLabel } from './accountsLogic';

type Dialog = { t: 'add' } | { t: 'edit'; a: ManagedAccount } | { t: 'reconcile'; a: ManagedAccount } | { t: 'transfer'; from?: string } | { t: 'currencies' } | null;

const act = 'inline-flex min-h-[44px] items-center gap-1 whitespace-nowrap rounded-xl px-2 text-[13px] font-semibold hover:bg-raised';
const ico = 'hidden h-4 w-4 min-[400px]:block';

interface RowProps { a: ManagedAccount; index: number; count: number; ctx: FormCtx; label: string; icon: string; color: string; onMove: (d: -1 | 1) => void; onEdit: () => void; onReconcile: () => void; onTransfer: () => void }

function Row({ a, index, count, ctx, label, icon, color, onMove, onEdit, onReconcile, onTransfer }: RowProps) {
  const s = useSortable({ id: a.id });
  const foreign = a.currencyCode !== ctx.baseCurrency;
  const base = foreign ? ctx.rates.convert(a.balanceMinor, a.currencyCode, ctx.baseCurrency, ctx.registry) : undefined;
  return (
    <li ref={s.setNodeRef} style={{ transform: CSS.Transform.toString(s.transform), transition: s.transition }} data-testid="account-row" data-account={a.name}
      className={`rounded-2xl bg-surface p-3 shadow-sm ring-1 ring-line ${s.isDragging ? 'relative z-10 shadow-2xl ring-2 ring-brand' : ''}`}>
      <div className="flex items-center gap-2">
        <button type="button" ref={s.setActivatorNodeRef} {...s.attributes} {...s.listeners} aria-label={`اسحب لإعادة ترتيب ${a.name}`} className="grid h-11 w-9 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-mute active:cursor-grabbing"><GripVertical className="h-5 w-5" aria-hidden="true" /></button>
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-white" style={{ backgroundColor: color }}><NamedIcon name={icon} className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold">{a.name}</p>
          <p className="text-xs text-mute">{label} · <span className="num">{a.currencyCode}</span></p>
        </div>
        <div className="text-end">
          <Money minor={a.balanceMinor} code={a.currencyCode} registry={ctx.registry} className={`block text-lg font-bold ${a.balanceMinor < 0 ? 'text-expense' : ''}`} />
          {foreign && <span className="block text-xs text-mute">{base !== undefined ? <>≈ <Money minor={base} code={ctx.baseCurrency} registry={ctx.registry} /></> : 'مفيش سعر صرف'}</span>}
        </div>
      </div>
      <div className="mt-2 flex items-center gap-0.5 border-t border-line pt-1">
        <button type="button" onClick={onTransfer} className={act}><ArrowLeftRight className={ico} aria-hidden="true" />تحويل</button>
        <button type="button" onClick={onReconcile} className={act}><Scale className={ico} aria-hidden="true" />تسوية رصيد</button>
        <button type="button" onClick={onEdit} className={act}><Pencil className={ico} aria-hidden="true" />تعديل</button>
        <span className="ms-auto flex">
          <button type="button" aria-label={`حرّك ${a.name} لفوق`} disabled={index === 0} onClick={() => onMove(-1)} className="grid h-11 w-10 place-items-center rounded-full hover:bg-raised disabled:opacity-30"><ChevronUp className="h-5 w-5" /></button>
          <button type="button" aria-label={`حرّك ${a.name} لتحت`} disabled={index === count - 1} onClick={() => onMove(1)} className="grid h-11 w-10 place-items-center rounded-full hover:bg-raised disabled:opacity-30"><ChevronDown className="h-5 w-5" /></button>
        </span>
      </div>
    </li>
  );
}

export function AccountsScreen({ ctx, refreshRates }: { ctx: FormCtx; refreshRates?: RefreshFn }) {
  const toast = useToast();
  const { rows, isLoading, error, refetch } = useManagedAccounts();
  const types = useAccountTypes();
  const reorder = useReorderAccounts();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [showArchived, setShowArchived] = useState(false);
  const custom = types.data ?? [];

  const active = useMemo(() => rows.filter((a) => a.isActive), [rows]);
  const archived = useMemo(() => rows.filter((a) => !a.isActive), [rows]);
  const meta = (a: ManagedAccount) => {
    const t = a.typeId ? custom.find((x) => x.id === a.typeId) : undefined;
    return { label: typeLabel(a, custom), icon: a.icon ?? t?.icon ?? ACCOUNT_ICON[a.type] ?? 'wallet', color: colorFor(a.color, rows.findIndex((x) => x.id === a.id)) };
  };

  const totals = useMemo(() => computeTotals(active, ctx.rates, ctx.baseCurrency, ctx.registry), [active, ctx]);
  const donut = useMemo(() => donutData(active.map((a) => ({ id: a.id, name: a.name, currencyCode: a.currencyCode, balanceMinor: a.balanceMinor, color: meta(a).color })), ctx.rates, ctx.baseCurrency, ctx.registry),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, ctx, custom]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const save = (ids: string[]) => reorder.mutate(ids, { onError: (e) => toast.show({ text: `الترتيب ماتحفظش: ${toAppError(e).messageAr}`, tone: 'error' }) });
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const ids = active.map((a) => a.id);
    save(arrayMove(ids, ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id))));
  };
  const move = (i: number, d: -1 | 1) => { const ids = active.map((a) => a.id); const j = i + d; if (j < 0 || j >= ids.length) return; save(arrayMove(ids, i, j)); };

  if (isLoading) return <LoadingBlock label="جاري تحميل المصادر" rows={4} />;
  if (error) return <ErrorBox error={error} onRetry={refetch} />;

  const baseName = ctx.registry.has(ctx.baseCurrency) ? ctx.registry.get(ctx.baseCurrency).nameAr : ctx.baseCurrency;
  return (
    <div className="space-y-4" data-testid="accounts-screen">
      <div className="space-y-2">
        <h2 className="text-xl font-bold">إدارة المصادر</h2>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => setDialog({ t: 'add' })} className="inline-flex min-h-[48px] items-center justify-center gap-1 rounded-xl bg-brand px-3 font-bold text-on-brand"><Plus className="h-5 w-5" aria-hidden="true" />مصدر جديد</button>
          <button type="button" onClick={() => setDialog({ t: 'currencies' })} className="inline-flex min-h-[48px] items-center justify-center gap-1 rounded-xl bg-raised px-3 text-sm font-semibold"><Coins className="h-5 w-5" aria-hidden="true" />العملات والأسعار</button>
        </div>
      </div>

      <section aria-label="ملخص الأرصدة" className="rounded-3xl bg-brand p-4 text-on-brand shadow-fab">
        <p className="text-sm opacity-90">الإجمالي الكلي ({baseName})</p>
        <p className="mt-1 text-3xl font-bold" data-testid="accounts-total"><Money minor={totals.totalBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} /></p>
        {totals.byCurrency.length > 0 && (
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-testid="accounts-breakdown">
            {totals.byCurrency.map((c, i) => <span key={c.code} className="inline-flex items-center gap-2">{i > 0 && <span aria-hidden="true">+</span>}<span className="num">{fmt(c.balanceMinor, c.code, ctx.registry)}</span></span>)}
          </p>
        )}
        {totals.missing.length > 0 && <p role="note" className="mt-2 rounded-lg bg-black/20 px-2 py-1 text-sm">مش محسوب في الإجمالي: {totals.missing.join('، ')} (مفيش سعر صرف). أضف السعر من «العملات والأسعار».</p>}
      </section>

      {active.length === 0 ? (
        <EmptyState title="مفيش مصادر نشطة" hint="أضف مصدر (كاش، محفظة، فيزا…) عشان تبدأ تسجّل." action={<button type="button" onClick={() => setDialog({ t: 'add' })} className="min-h-[48px] rounded-2xl bg-brand px-5 font-bold text-on-brand">إضافة مصدر</button>} />
      ) : (
        <>
          <section aria-label="توزيع الرصيد على المصادر" className="rounded-3xl bg-surface p-4 ring-1 ring-line">
            <h3 className="mb-2 font-bold">توزيع الرصيد</h3>
            {donut.slices.length === 0 ? <p className="text-sm text-mute">مفيش أرصدة موجبة تتعرض في الرسم.</p> : (
              <div className="flex flex-col items-center gap-3 sm:flex-row">
                <Donut slices={donut.slices} centerLabel="الإجمالي" centerValue={fmt(donut.totalMinor, ctx.baseCurrency, ctx.registry, { trimZeros: true })}
                  ariaLabel={`توزيع الرصيد: ${donut.slices.map((s) => `${s.name} ${s.pct.toFixed(0)}%`).join('، ')}`} />
                <ul className="w-full flex-1 space-y-1" data-testid="donut-legend">
                  {donut.slices.map((s) => (
                    <li key={s.id} className="flex items-center gap-2 text-sm"><span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: s.color }} aria-hidden="true" />
                      <span className="flex-1 truncate">{s.name}</span><span className="num font-semibold">{s.pct.toFixed(1)}%</span></li>
                  ))}
                </ul>
              </div>
            )}
            {donut.skipped.length > 0 && <p className="mt-2 text-xs text-mute" role="note">خارج الرسم: {donut.skipped.map((s) => `${s.name} (${s.reason === 'no_rate' ? 'مفيش سعر صرف' : 'رصيد سالب'})`).join('، ')}</p>}
          </section>

          <section aria-label="المصادر النشطة">
            <p className="mb-2 text-sm text-mute">اسحب المقبض (⋮⋮) أو استخدم الأسهم لإعادة الترتيب. نفس الترتيب بيظهر في الدخل والمصروف والتحويل.</p>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              <SortableContext items={active.map((a) => a.id)} strategy={verticalListSortingStrategy}>
                <ul className="space-y-2">
                  {active.map((a, i) => { const m = meta(a); return (
                    <Row key={a.id} a={a} index={i} count={active.length} ctx={ctx} {...m} onMove={(d) => move(i, d)}
                      onEdit={() => setDialog({ t: 'edit', a })} onReconcile={() => setDialog({ t: 'reconcile', a })} onTransfer={() => setDialog({ t: 'transfer', from: a.id })} />
                  ); })}
                </ul>
              </SortableContext>
            </DndContext>
          </section>
        </>
      )}

      {archived.length > 0 && (
        <section aria-label="المصادر المؤرشفة">
          <button type="button" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)} className="flex min-h-[44px] items-center gap-1 font-semibold text-mute">
            <ChevronDown className={`h-5 w-5 transition ${showArchived ? 'rotate-180' : ''}`} aria-hidden="true" />مؤرشفة ({archived.length})</button>
          {showArchived && (
            <ul className="space-y-2">
              {archived.map((a) => (
                <li key={a.id} className="flex items-center gap-3 rounded-2xl bg-raised p-3 opacity-80" data-testid="archived-row">
                  <div className="min-w-0 flex-1"><p className="truncate font-semibold">{a.name}</p><p className="text-xs text-mute">{typeLabel(a, custom)} · <span className="num">{a.currencyCode}</span></p></div>
                  <Money minor={a.balanceMinor} code={a.currencyCode} registry={ctx.registry} className="font-semibold" />
                  <button type="button" onClick={() => setDialog({ t: 'edit', a })} className="min-h-[44px] rounded-xl bg-surface px-3 font-semibold">تعديل / تفعيل</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {dialog?.t === 'add' && <AccountSheet ctx={ctx} onClose={() => setDialog(null)} />}
      {dialog?.t === 'edit' && <AccountSheet ctx={ctx} account={dialog.a} onClose={() => setDialog(null)} />}
      {dialog?.t === 'reconcile' && <ReconcileSheet ctx={ctx} account={dialog.a} onClose={() => setDialog(null)} />}
      {dialog?.t === 'transfer' && <AddSheet ctx={ctx} initial={{ kind: 'transfer', ...(dialog.from ? { accountId: dialog.from } : {}) }} onClose={() => setDialog(null)} />}
      {dialog?.t === 'currencies' && <CurrenciesSheet ctx={ctx} {...(refreshRates ? { refreshRates } : {})} onClose={() => setDialog(null)} />}
    </div>
  );
}

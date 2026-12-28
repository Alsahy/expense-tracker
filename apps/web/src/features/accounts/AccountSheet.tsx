import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Lock, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { fromMinor, toAppError } from '@expense/shared';
import { Sheet } from '@/ui/Sheet';
import { NamedIcon } from '@/ui/icons';
import { Money } from '@/ui/money';
import { useToast } from '@/ui/toast';
import { useServices } from '@/data/services';
import { useCurrencyList } from '@/data/queries';
import {
  useAccountTypes, useArchiveAccount, useCreateAccountType, useDeleteAccount, useDeleteAccountType, useEnabledCurrencies, useSaveAccount, type ManagedAccount,
} from '@/data/accountsData';
import type { FormCtx } from '../add/formLogic';
import { BUILTIN_TYPES, PALETTE, TYPE_ICONS, TYPE_LABEL, openingDelta, parseSigned } from './accountsLogic';

const NEW_TYPE = '__new__';
const field = 'h-12 w-full rounded-xl border border-line bg-bg px-3 text-lg';

/** value of the type <select>: a built-in key, or "c:<id>" for a custom type */
const typeValue = (a?: ManagedAccount) => (a?.typeId ? `c:${a.typeId}` : a?.type ?? 'cash');

export function AccountSheet({ ctx, account, onClose }: { ctx: FormCtx; account?: ManagedAccount; onClose: () => void }) {
  const toast = useToast();
  const { repos } = useServices();
  const isEdit = !!account;
  const types = useAccountTypes();
  const enabled = useEnabledCurrencies();
  const ccyList = useCurrencyList();
  const save = useSaveAccount({ today: ctx.today });
  const archive = useArchiveAccount({ today: ctx.today });
  const del = useDeleteAccount();
  const createType = useCreateAccountType();
  const deleteType = useDeleteAccountType();

  // an account that already has ANY transaction can never change currency (and can only be archived)
  const hasTx = useQuery({ queryKey: ['hasTx', account?.id], enabled: isEdit, queryFn: () => repos.accounts.hasTransactions(account!.id), staleTime: 0 });
  const locked = isEdit && (hasTx.data ?? true);       // while unknown, stay on the safe side

  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState(typeValue(account));
  const [currency, setCurrency] = useState(account?.currencyCode ?? ctx.baseCurrency);
  const digits = ctx.registry.has(currency) ? ctx.registry.digits(currency) : 2;
  const plain = (minor: number, d: number) => fromMinor(minor, d).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  const [opening, setOpening] = useState(account ? plain(account.openingBalanceMinor, digits) : '');
  const [color, setColor] = useState<string>(account?.color ?? PALETTE[(ctx.accounts.length) % PALETTE.length]!);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newTypeName, setNewTypeName] = useState('');
  const [newTypeIcon, setNewTypeIcon] = useState<string>(TYPE_ICONS[0]);
  const [manageTypes, setManageTypes] = useState(false);

  const currencies = useMemo(() => {
    const meta = new Map((ccyList.data ?? ctx.registry.active()).map((c) => [c.code, c]));
    const codes = new Set<string>([...(enabled.data ?? ctx.registry.active().map((c) => c.code)), ctx.baseCurrency, ...(account ? [account.currencyCode] : [])]);
    return [...codes].filter((c) => meta.has(c) && (meta.get(c)!.isActive || c === account?.currencyCode)).sort().map((c) => meta.get(c)!);
  }, [ccyList.data, enabled.data, ctx.registry, ctx.baseCurrency, account]);

  const openingMinor = opening.trim() === '' ? 0 : parseSigned(opening, digits);
  const oldOpening = account?.openingBalanceMinor ?? 0;
  const openingChanged = isEdit && openingMinor !== null && openingMinor !== oldOpening;
  const delta = openingChanged ? openingDelta(openingMinor!, oldOpening) : 0;
  const custom = types.data ?? [];

  const submit = () => {
    setError(null);
    if (name.trim() === '') { setError('اكتب اسم المصدر'); return; }
    if (openingMinor === null) { setError('الرصيد الافتتاحي لازم يكون رقم'); return; }
    if (type === NEW_TYPE) { setError('اكتب اسم النوع الجديد واضغط إضافة، أو اختار نوع موجود'); return; }
    if (openingChanged && !ack) { setError('أكّد إنك فاهم تأثير تعديل الرصيد الافتتاحي'); return; }
    const typeId = type.startsWith('c:') ? type.slice(2) : null;
    const builtin = (typeId ? 'other' : type) as never;
    const onOk = () => { toast.show({ text: isEdit ? 'اتحفظ التعديل' : 'اتضاف المصدر', tone: 'success' }); onClose(); };
    const onErr = (e: unknown) => setError(toAppError(e).messageAr);
    if (isEdit) {
      save.mutate({ id: account!.id, patch: {
        name: name.trim(), type: builtin, typeId, color, openingBalanceMinor: openingMinor,
        ...(!locked && currency !== account!.currencyCode ? { currencyCode: currency } : {}),
      } }, { onSuccess: onOk, onError: onErr });
    } else {
      save.mutate({ create: { name: name.trim(), type: builtin, typeId, currencyCode: currency, openingBalanceMinor: openingMinor, color } }, { onSuccess: onOk, onError: onErr });
    }
  };

  const addType = () => {
    const n = newTypeName.trim();
    if (!n) { setError('اكتب اسم النوع'); return; }
    createType.mutate({ name: n, icon: newTypeIcon }, {
      onSuccess: (t) => { setType(`c:${t.id}`); setNewTypeName(''); setError(null); },
      onError: (e) => setError(toAppError(e).messageAr),
    });
  };

  const doArchive = (active: boolean) => archive.mutate({ id: account!.id, active }, {
    onSuccess: () => { toast.show({ text: active ? 'اتفعّل المصدر تاني' : 'اتأرشف المصدر. سجل معاملاته محفوظ.', tone: 'info' }); onClose(); },
    onError: (e) => setError(toAppError(e).messageAr),
  });
  const doDelete = () => del.mutate(account!.id, {
    onSuccess: () => { toast.show({ text: 'اتحذف المصدر نهائيًا', tone: 'info' }); onClose(); },
    onError: (e) => { setConfirmDelete(false); setError(toAppError(e).messageAr); void hasTx.refetch(); },
  });

  const busy = save.isPending || archive.isPending || del.isPending;
  const sym = ctx.registry.has(currency) ? ctx.registry.get(currency).symbol : currency;

  return (
    <Sheet title={isEdit ? 'تعديل مصدر' : 'إضافة مصدر'} onClose={onClose} testId="account-sheet"
      footer={<button type="button" disabled={busy} onClick={submit} className="mb-3 min-h-[56px] w-full rounded-2xl bg-brand text-lg font-bold text-on-brand disabled:opacity-50">{isEdit ? 'حفظ التعديل' : 'إضافة المصدر'}</button>}>
      <div className="space-y-4">
        {account && !account.isActive && <p role="note" className="rounded-xl bg-raised p-2 text-sm">المصدر ده مؤرشف ومش بيظهر في الاختيار.</p>}

        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">الاسم</span>
          <input aria-label="اسم المصدر" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className={field} placeholder="مثال: فيزا الأهلي" /></label>

        <div>
          <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">النوع</span>
            <select aria-label="نوع المصدر" value={type} onChange={(e) => setType(e.target.value)} className={field}>
              <optgroup label="الأنواع الأساسية">{BUILTIN_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</optgroup>
              {custom.length > 0 && <optgroup label="أنواعي">{custom.map((t) => <option key={t.id} value={`c:${t.id}`}>{t.name}</option>)}</optgroup>}
              <option value={NEW_TYPE}>+ نوع جديد…</option>
            </select></label>
          {type === NEW_TYPE && (
            <div className="mt-2 space-y-2 rounded-2xl bg-raised p-3">
              <input aria-label="اسم النوع الجديد" value={newTypeName} maxLength={60} onChange={(e) => setNewTypeName(e.target.value)} placeholder="مثال: صندوق العيلة" className={field} />
              <div role="radiogroup" aria-label="أيقونة النوع" className="flex flex-wrap gap-2">
                {TYPE_ICONS.map((i) => (
                  <button key={i} type="button" role="radio" aria-checked={newTypeIcon === i} aria-label={i} onClick={() => setNewTypeIcon(i)}
                    className={`grid h-11 w-11 place-items-center rounded-xl border-2 ${newTypeIcon === i ? 'border-brand bg-brand/15' : 'border-transparent bg-surface'}`}><NamedIcon name={i} className="h-5 w-5" /></button>
                ))}
              </div>
              <button type="button" onClick={addType} disabled={createType.isPending} className="inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-ink px-4 font-bold text-bg"><Plus className="h-5 w-5" aria-hidden="true" />إضافة النوع</button>
            </div>
          )}
          {custom.length > 0 && (
            <div className="mt-1">
              <button type="button" aria-expanded={manageTypes} onClick={() => setManageTypes((v) => !v)} className="min-h-[44px] text-sm font-semibold text-brand underline underline-offset-4">إدارة أنواعي</button>
              {manageTypes && (
                <ul className="divide-y divide-line rounded-xl bg-raised">
                  {custom.map((t) => (
                    <li key={t.id} className="flex items-center gap-2 px-3 py-1"><NamedIcon name={t.icon} className="h-5 w-5" /><span className="flex-1">{t.name}</span>
                      <button type="button" aria-label={`حذف النوع ${t.name}`} onClick={() => deleteType.mutate(t.id, { onError: (e) => setError(toAppError(e).messageAr), onSuccess: () => { if (type === `c:${t.id}`) setType('other'); } })}
                        className="grid h-11 w-11 place-items-center rounded-full text-expense"><Trash2 className="h-5 w-5" /></button></li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div>
          <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">العملة</span>
            <select aria-label="عملة المصدر" value={currency} disabled={locked} onChange={(e) => { setCurrency(e.target.value); }} className={`${field} disabled:opacity-60`}>
              {currencies.map((c) => <option key={c.code} value={c.code}>{c.nameAr} ({c.code})</option>)}
            </select></label>
          {locked && <p className="mt-1 flex items-start gap-1 text-sm text-mute" data-testid="currency-locked"><Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />العملة مقفولة لأن المصدر عليه معاملات. لو محتاج عملة تانية أنشئ مصدر جديد.</p>}
          {!isEdit && <p className="mt-1 text-sm text-mute">مش هتقدر تغيّر العملة بعد أول معاملة. لو العملة مش موجودة فعّلها من «العملات والأسعار».</p>}
        </div>

        <label className="block"><span className="mb-1 block text-sm font-semibold text-mute">الرصيد الافتتاحي ({sym})</span>
          <input aria-label="الرصيد الافتتاحي" inputMode="decimal" value={opening} onChange={(e) => { setOpening(e.target.value); setAck(false); }} placeholder="0" className={`${field} num`} /></label>

        {openingChanged && (
          <div role="alert" data-testid="opening-warning" className="space-y-2 rounded-2xl border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            <p className="flex items-start gap-2 font-bold"><TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />تعديل الرصيد الافتتاحي بيغيّر رصيد المصدر الحالي بنفس الفرق
              ({delta > 0 ? '+' : ''}<Money minor={delta} code={currency} registry={ctx.registry} />) وكمان بيغيّر الإجمالي. لو قصدك تطابق الرصيد الفعلي، استخدم «تسوية الرصيد» لأنها بتسجّل الفرق كمعاملة واضحة.</p>
            <label className="flex min-h-[44px] items-center gap-2 font-semibold"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="h-5 w-5" />فاهم، عدّل الرصيد الافتتاحي</label>
          </div>
        )}

        <div role="radiogroup" aria-label="اللون" className="flex flex-wrap gap-2">
          {PALETTE.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={`لون ${c}`} onClick={() => setColor(c)} style={{ backgroundColor: c }}
              className={`h-11 w-11 rounded-full ring-offset-2 ring-offset-surface ${color === c ? 'ring-2 ring-ink' : ''}`} />
          ))}
        </div>

        {error && <p role="alert" className="rounded-xl bg-expense/10 p-2 text-sm font-semibold text-expense">{error}</p>}

        {isEdit && (
          <section aria-label="أرشفة أو حذف" className="space-y-2 border-t border-line pt-3">
            {account!.isActive ? (
              <button type="button" disabled={busy} onClick={() => doArchive(false)} className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-raised font-semibold"><Archive className="h-5 w-5" aria-hidden="true" />أرشفة المصدر (تعطيل)</button>
            ) : (
              <button type="button" disabled={busy} onClick={() => doArchive(true)} className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-raised font-semibold"><ArchiveRestore className="h-5 w-5" aria-hidden="true" />إعادة تفعيل المصدر</button>
            )}
            {hasTx.data === true && <p className="text-sm text-mute" data-testid="delete-blocked">الحذف النهائي غير متاح لأن عليه معاملات. الأرشفة بتخفيه من الاختيار وتحافظ على السجل.</p>}
            {hasTx.data === false && (confirmDelete ? (
              <div className="flex gap-2"><button type="button" onClick={doDelete} disabled={busy} className="min-h-[48px] flex-1 rounded-xl bg-expense font-bold text-white">تأكيد الحذف النهائي</button>
                <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-[48px] rounded-xl bg-raised px-4 font-semibold">إلغاء</button></div>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl text-expense ring-1 ring-expense/40"><Trash2 className="h-5 w-5" aria-hidden="true" />حذف نهائي (مفيش عليه معاملات)</button>
            ))}
          </section>
        )}
      </div>
    </Sheet>
  );
}

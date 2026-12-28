import { Delete } from 'lucide-react';
import { NamedIcon, ACCOUNT_ICON } from '@/ui/icons';
import { Money } from '@/ui/money';
import type { AccountView, CategoryView, FormCtx, PadKey } from './formLogic';

export function SegmentedKind({ value, onChange }: { value: string; onChange: (k: 'expense' | 'income' | 'transfer') => void }) {
  const items = [['expense', 'مصروف', 'bg-expense text-white dark:text-black'], ['income', 'دخل', 'bg-income text-white dark:text-black'], ['transfer', 'تحويل', 'bg-brand text-on-brand']] as const;
  return (
    <div role="radiogroup" aria-label="نوع المعاملة" className="grid grid-cols-3 gap-2">
      {items.map(([k, label, on]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} onClick={() => onChange(k)}
          className={`min-h-[52px] rounded-2xl text-lg font-bold transition ${value === k ? on : 'bg-raised text-ink hover:brightness-95'}`}>{label}</button>
      ))}
    </div>
  );
}

const KEYS: { k: PadKey; label: string; aria?: string }[] = [
  { k: '1', label: '1' }, { k: '2', label: '2' }, { k: '3', label: '3' }, { k: '4', label: '4' }, { k: '5', label: '5' }, { k: '6', label: '6' },
  { k: '7', label: '7' }, { k: '8', label: '8' }, { k: '9', label: '9' }, { k: '.', label: '.', aria: 'فاصلة عشرية' }, { k: '0', label: '0' }, { k: 'back', label: '⌫', aria: 'مسح رقم' },
];
export function AmountPad({ onKey, allowDecimal }: { onKey: (k: PadKey) => void; allowDecimal: boolean }) {
  return (
    <div className="grid grid-cols-3 gap-2" dir="ltr" role="group" aria-label="لوحة الأرقام">
      {KEYS.map(({ k, label, aria }) => (
        <button key={k} type="button" aria-label={aria ?? label} disabled={k === '.' && !allowDecimal}
          onClick={() => onKey(k)} onDoubleClick={k === 'back' ? () => onKey('clear') : undefined}
          className="grid min-h-[58px] place-items-center rounded-2xl bg-raised text-2xl font-semibold active:scale-95 active:brightness-90 disabled:opacity-30">
          {k === 'back' ? <Delete className="h-7 w-7" aria-hidden="true" /> : <span className="num">{label}</span>}
        </button>
      ))}
    </div>
  );
}

export function CategoryGrid({ cats, value, onChange }: { cats: CategoryView[]; value: string | null; onChange: (id: string | null) => void }) {
  return (
    <div role="radiogroup" aria-label="الفئة" className="grid grid-cols-4 gap-2">
      {cats.map((c) => (
        <button key={c.id} type="button" role="radio" aria-checked={value === c.id} onClick={() => onChange(value === c.id ? null : c.id)}
          className={`flex min-h-[78px] flex-col items-center justify-center gap-1 rounded-2xl border-2 px-1 py-2 text-center text-[13px] font-medium leading-tight ${value === c.id ? 'border-brand bg-brand/15' : 'border-transparent bg-raised'}`}>
          <NamedIcon name={c.icon} /><span className="line-clamp-2">{c.name}</span>
        </button>
      ))}
    </div>
  );
}

/** ALL active sources together, each with its balance in its own currency (same list for income and expense) */
export function AccountPicker({ accounts, value, onChange, ctx, label, exclude = [] }: { accounts: readonly AccountView[]; value: string | null; onChange: (id: string) => void; ctx: FormCtx; label: string; exclude?: (string | null)[] }) {
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2">
      {accounts.filter((a) => !exclude.includes(a.id)).map((a) => (
        <button key={a.id} type="button" role="radio" aria-checked={value === a.id} onClick={() => onChange(a.id)}
          className={`flex min-h-[64px] items-center gap-2 rounded-2xl border-2 p-2 text-start ${value === a.id ? 'border-brand bg-brand/15' : 'border-transparent bg-raised'}`}>
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface"><NamedIcon name={ACCOUNT_ICON[a.type] ?? 'wallet'} className="h-5 w-5" /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{a.name}</span>
            <Money minor={a.balanceMinor} code={a.currencyCode} registry={ctx.registry} className={`text-xs ${a.balanceMinor < 0 ? 'text-expense' : 'text-mute'}`} />
          </span>
        </button>
      ))}
    </div>
  );
}

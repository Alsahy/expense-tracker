import { ArrowLeftRight, Loader2, TriangleAlert } from 'lucide-react';
import type { FormCtx } from '@/features/add/formLogic';
import { NamedIcon } from '@/ui/icons';
import { Money } from '@/ui/money';
import { groupEntries, type Entry, type TxRow } from '@/data/summary';

function EntryRow({ e, ctx, onOpen }: { e: Entry; ctx: FormCtx; onOpen: (r: TxRow) => void }) {
  const r = e.main;
  const split = e.rows.length > 1;
  const acc = (id: string | null) => ctx.accounts.find((a) => a.id === id)?.name ?? 'مصدر مؤرشف';
  const cat = ctx.categories.find((c) => c.id === r.categoryId);
  const isTransfer = r.kind === 'transfer';
  const title = isTransfer ? `تحويل: ${acc(r.accountId)} ← ${acc(r.toAccountId)}` : cat?.name ?? (r.kind === 'income' ? 'دخل' : 'مصروف');
  const sub = [r.note, split ? e.rows.map((x) => acc(x.accountId)).join(' + ') : isTransfer ? null : acc(r.accountId)].filter(Boolean).join(' · ');
  const sign = r.kind === 'income' ? 1 : isTransfer ? 0 : -1;
  const tone = r.kind === 'income' ? 'text-income' : isTransfer ? 'text-ink' : 'text-expense';
  const foreign = !split && r.currencyCode !== ctx.baseCurrency;
  const minor = split ? e.totalBaseMinor : r.amountMinor;
  const code = split ? ctx.baseCurrency : r.currencyCode;
  return (
    <li>
      <button type="button" onClick={() => onOpen(r)} data-testid="tx-row" aria-label={`${title}، ${sub}`}
        className={`flex min-h-[68px] w-full items-center gap-3 rounded-2xl bg-surface px-3 py-2 text-start shadow-sm ring-1 ring-line transition hover:ring-brand ${r.pending ? 'opacity-70' : ''}`}>
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-raised text-brand">
          {isTransfer ? <ArrowLeftRight className="h-5 w-5" aria-hidden="true" /> : <NamedIcon name={cat?.icon} className="h-5 w-5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold">{title}</span>
          <span className="flex items-center gap-1 truncate text-sm text-mute">
            {r.pending && <><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /><span>جاري الحفظ…</span></>}
            {!r.pending && sub}
            {r.needsReview && <span className="inline-flex items-center gap-1 rounded-full bg-warn/15 px-2 text-xs font-semibold text-warn"><TriangleAlert className="h-3 w-3" aria-hidden="true" />راجعها</span>}
          </span>
        </span>
        <span className="shrink-0 text-end">
          <Money minor={sign < 0 ? -minor : minor} code={code} registry={ctx.registry} signed={sign !== 0} className={`font-bold ${tone}`} />
          {foreign && <span className="block text-xs text-mute">≈ <Money minor={r.amountBaseMinor} code={ctx.baseCurrency} registry={ctx.registry} /></span>}
          {split && <span className="block text-xs text-mute">مقسّمة على {e.rows.length}</span>}
        </span>
      </button>
    </li>
  );
}

export function TransactionList({ rows, ctx, onOpen }: { rows: readonly TxRow[]; ctx: FormCtx; onOpen: (r: TxRow) => void }) {
  return <ul className="space-y-2" aria-label="المعاملات">{groupEntries(rows).map((e) => <EntryRow key={e.key} e={e} ctx={ctx} onOpen={onOpen} />)}</ul>;
}

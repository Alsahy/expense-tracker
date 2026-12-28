import { useState } from 'react';
import { createPortal } from 'react-dom';
import { CloudOff, Loader2, RefreshCw, TriangleAlert, Wifi } from 'lucide-react';
import { Sheet } from '@/ui/Sheet';
import { useSyncOptional, useSyncStatus } from './context';
import type { QueuedOp } from './queueStore';

const kindLabel = (op: QueuedOp) => (op.mode === 'split' ? 'مقسّمة' : op.input.kind === 'income' ? 'دخل' : op.input.kind === 'transfer' ? 'تحويل' : 'مصروف');
const total = (op: QueuedOp) => (op.mode === 'split' ? (op.input as { totalMinor: number }).totalMinor : (op.input as { amountMinor: number }).amountMinor);

type Tone = 'ok' | 'off' | 'busy' | 'warn' | 'bad';
const TONE: Record<Tone, string> = {
  ok: 'bg-income/10 text-income', off: 'bg-raised text-ink ring-1 ring-line', busy: 'bg-brand/10 text-brand', warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-300', bad: 'bg-expense/10 text-expense',
};

/** the one place that always says: connected / offline / syncing / how many are waiting */
export function describeStatus(s: { online: boolean; syncing: boolean; pending: number; failed: number }): { tone: Tone; label: string } {
  const waiting = s.pending > 0 ? ` · ${s.pending} معلّقة` : '';
  if (s.failed > 0) return { tone: 'bad', label: `${s.failed} فشلت${waiting}` };
  if (!s.online) return { tone: 'off', label: `غير متصل${waiting}` };
  if (s.syncing) return { tone: 'busy', label: `جاري المزامنة${s.pending ? ` (${s.pending})` : '…'}` };
  if (s.pending > 0) return { tone: 'warn', label: `${s.pending} معلّقة` };
  return { tone: 'ok', label: 'متصل' };
}

export function SyncBadge() {
  const sync = useSyncOptional(); const st = useSyncStatus();
  const [open, setOpen] = useState(false);
  if (!sync) return null;
  const { tone, label } = describeStatus(st);
  const Icon = st.failed ? TriangleAlert : !st.online ? CloudOff : st.syncing ? Loader2 : st.pending ? RefreshCw : Wifi;
  return (
    <>
      <button type="button" data-testid="sync-badge" data-state={tone} onClick={() => setOpen(true)} aria-label={`حالة المزامنة: ${label}`}
        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-3 text-xs font-bold ${TONE[tone]}`}>
        <Icon className={`h-4 w-4 ${st.syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
        <span role="status" aria-live="polite">{label}</span>
      </button>
      {/* portal: the header has a backdrop filter, which would otherwise become the containing block of the fixed sheet */}
      {open && createPortal(<SyncSheet onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function SyncSheet({ onClose }: { onClose: () => void }) {
  const { engine, realtime } = useSyncOptional()!; const st = useSyncStatus();
  const ops = engine.ops();
  const { label } = describeStatus(st);
  return (
    <Sheet title="حالة المزامنة" onClose={onClose} testId="sync-sheet">
      <div className="space-y-4 pb-4">
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-2xl bg-raised p-3"><dt className="text-xs text-mute">الحالة</dt><dd className="font-bold" data-testid="sync-label">{label}</dd></div>
          <div className="rounded-2xl bg-raised p-3"><dt className="text-xs text-mute">التحديث اللحظي</dt><dd className="font-bold">{realtime === 'live' ? 'شغّال' : realtime === 'off' ? 'مش مفعّل' : realtime === 'connecting' ? 'بيتوصّل…' : 'مقطوع (بيحاول تاني)'}</dd></div>
          <div className="col-span-2 rounded-2xl bg-raised p-3"><dt className="text-xs text-mute">آخر مزامنة ناجحة</dt><dd className="font-bold">{st.lastSyncAt ? new Date(st.lastSyncAt).toLocaleTimeString('ar-EG') : 'لسه'}</dd></div>
        </dl>
        {ops.length === 0 ? <p className="text-sm text-mute">مفيش عمليات معلّقة. كل حاجة اتسجّلت على السيرفر.</p> : (
          <ul className="space-y-2" aria-label="العمليات المعلّقة" data-testid="queue-list">
            {ops.map((op) => (
              <li key={op.id} data-status={op.status} className="rounded-2xl bg-raised p-3 text-sm">
                <p className="font-bold">{kindLabel(op)} · <span className="num">{(total(op) / 100).toFixed(2)}</span> · <span className="num">{op.rows[0]?.occurredOn ?? ''}</span></p>
                {op.rows[0]?.note && <p className="text-mute">{op.rows[0].note}</p>}
                {op.status === 'failed'
                  ? <><p role="alert" className="mt-1 font-medium text-expense">{op.error?.messageAr ?? 'السيرفر رفض العملية'}</p>
                      <div className="mt-2 flex gap-2">
                        <button type="button" className="min-h-[44px] rounded-xl bg-ink px-4 font-bold text-bg" onClick={() => void engine.retryNow(true)}>حاول تاني</button>
                        <button type="button" className="min-h-[44px] rounded-xl px-4 font-bold text-expense ring-1 ring-expense" onClick={() => void engine.discard(op.id)}>احذفها</button>
                      </div></>
                  : <p className="mt-1 text-xs text-mute">محفوظة على جهازك، هتتبعت أول ما النت يرجع{op.attempts ? ` (محاولات: ${op.attempts})` : ''}.</p>}
              </li>))}
          </ul>)}
        <button type="button" onClick={() => void engine.retryNow(true)} disabled={!st.pending && !st.failed} className="min-h-[48px] w-full rounded-2xl bg-brand font-bold text-on-brand disabled:opacity-40">ابعت دلوقتي</button>
      </div>
    </Sheet>
  );
}

import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { toAppError } from '@expense/shared';

export function Skeleton({ className = '' }: { className?: string }) { return <div aria-hidden="true" className={`animate-pulse rounded-2xl bg-raised ${className}`} />; }

export function LoadingBlock({ label = 'جاري التحميل…', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-16" />)}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const e = toAppError(error);
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-3xl border border-expense/40 bg-expense/10 p-6 text-center">
      <AlertTriangle className="h-8 w-8 text-expense" aria-hidden="true" />
      <p className="font-semibold">{e.messageAr}</p>
      {onRetry && <button type="button" onClick={onRetry} className="inline-flex min-h-[48px] items-center gap-2 rounded-2xl bg-ink px-5 font-bold text-bg"><RefreshCw className="h-5 w-5" aria-hidden="true" />حاول تاني</button>}
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-3xl border-2 border-dashed border-line p-8 text-center">
      <Inbox className="h-9 w-9 text-mute" aria-hidden="true" />
      <p className="text-lg font-bold">{title}</p>
      {hint && <p className="text-sm text-mute">{hint}</p>}
      {action}
    </div>
  );
}

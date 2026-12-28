import { applyPwaUpdate, usePwaUpdateReady } from './registerPwa';

export function UpdateBanner() {
  if (!usePwaUpdateReady()) return null;
  return (
    <div role="status" data-testid="update-banner" className="fixed inset-x-3 top-3 z-50 flex items-center justify-between gap-3 rounded-2xl bg-ink p-3 text-bg shadow-fab">
      <span className="text-sm font-medium">فيه نسخة أحدث من التطبيق.</span>
      <button type="button" onClick={() => void applyPwaUpdate()} className="min-h-[44px] rounded-xl bg-brand px-4 font-bold text-on-brand">تحديث</button>
    </div>
  );
}

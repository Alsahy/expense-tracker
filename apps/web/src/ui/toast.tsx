import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

export interface ToastItem { id: number; text: string; tone: 'info' | 'error' | 'success'; action?: { label: string; run: () => void } }
interface ToastApi { show: (t: Omit<ToastItem, 'id'>, ms?: number) => number; dismiss: (id: number) => void }
const Ctx = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((l) => l.filter((x) => x.id !== id)), []);
  const show = useCallback((t: Omit<ToastItem, 'id'>, ms = t.action ? 7000 : 4000) => {
    const id = ++seq.current;
    setItems((l) => [...l.slice(-2), { ...t, id }]);
    if (ms > 0) setTimeout(() => dismiss(id), ms);
    return id;
  }, [dismiss]);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[70] flex flex-col items-center gap-2 px-4" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 rounded-2xl px-4 py-3 text-sm font-medium shadow-lg animate-fade ${t.tone === 'error' ? 'bg-expense text-white dark:text-black' : 'bg-ink text-bg'}`}>
            <span>{t.text}</span>
            {t.action && <button className="min-h-[44px] rounded-lg px-3 font-bold underline underline-offset-4" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
export function useToast(): ToastApi { const v = useContext(Ctx); if (!v) throw new Error('ToastProvider missing'); return v; }

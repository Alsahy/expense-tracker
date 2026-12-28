import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Bottom sheet on phones, centred dialog on laptops. Traps focus, closes on Esc / backdrop. */
export function Sheet({ title, onClose, children, header, footer, onKeyDown, testId }: { title: string; onClose: () => void; children: ReactNode; header?: ReactNode; footer?: ReactNode; onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; prev?.focus?.(); };
  }, []);
  const handle = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key === 'Tab' && ref.current) {
      const els = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!els.length) return;
      const first = els[0]!, last = els[els.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return;
    }
    onKeyDown?.(e);
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
      <div className="absolute inset-0 bg-black/50 animate-fade" onClick={onClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} data-testid={testId} onKeyDown={handle}
        className="relative flex max-h-[96dvh] w-full flex-col rounded-t-3xl bg-surface shadow-2xl outline-none animate-sheet md:max-w-lg md:rounded-3xl">
        <div className="relative flex h-12 shrink-0 items-center justify-end px-3">
          <div className="absolute inset-x-0 top-2 mx-auto h-1.5 w-10 rounded-full bg-line md:hidden" aria-hidden="true" />
          <h2 className="sr-only">{title}</h2>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="grid h-11 w-11 place-items-center rounded-full text-mute hover:bg-raised"><X className="h-6 w-6" /></button>
        </div>
        {header && <div className="shrink-0 px-4 pb-2">{header}</div>}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-2">{children}</div>
        {footer && <div className="safe-b border-t border-line bg-surface px-4 pt-3">{footer}</div>}
      </div>
    </div>
  );
}

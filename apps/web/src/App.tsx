import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, CalendarDays, DatabaseBackup, Home, Landmark, LogOut, Moon, MoreVertical, Plus, Sun, SunMoon } from 'lucide-react';
import { AddSheet } from '@/features/add/AddSheet';
import { HistoryScreen } from '@/features/HistoryScreen';
import { HomeScreen } from '@/features/HomeScreen';
import { AccountsScreen } from '@/features/accounts/AccountsScreen';
import { AnalyticsScreen } from '@/features/analytics/AnalyticsScreen';
import { BackupSheet } from '@/features/backup/BackupSheet';
import { useAppContext } from '@/data/queries';
import type { TxRow } from '@/data/summary';
import { ErrorBox, LoadingBlock } from '@/ui/states';
import { useTheme, type ThemeMode } from '@/ui/theme';
import { useToast } from '@/ui/toast';
import { SyncBadge } from '@/sync/SyncStatus';
import { useSyncOptional } from '@/sync/context';

export interface AppProps {
  onSignOut?: () => void | Promise<void>;
  /** optional automatic exchange-rate refresh (runs once per session, never blocks the UI) */
  refreshRates?: (currencies: string[], base: string, o?: { force?: boolean }) => Promise<unknown>;
  demo?: boolean;
}

function Menu({ onSignOut, onBackup, demo }: { onSignOut?: () => void; onBackup?: () => void; demo?: boolean }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useTheme();
  const item = (m: ThemeMode, label: string, I: typeof Sun) => (
    <button type="button" role="menuitemradio" aria-checked={mode === m} onClick={() => setMode(m)} className={`flex min-h-[48px] w-full items-center gap-2 rounded-xl px-3 text-start ${mode === m ? 'bg-brand/15 font-bold' : ''}`}><I className="h-5 w-5" aria-hidden="true" />{label}</button>
  );
  return (
    <div className="relative">
      <button type="button" aria-label="القائمة" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="grid h-11 w-11 place-items-center rounded-full hover:bg-raised"><MoreVertical className="h-6 w-6" /></button>
      {open && (
        <div role="menu" aria-label="القائمة" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)} className="absolute end-0 z-40 mt-1 w-64 rounded-2xl bg-surface p-2 shadow-2xl ring-1 ring-line">
          {item('light', 'فاتح', Sun)}{item('dark', 'داكن', Moon)}{item('system', 'حسب الجهاز', SunMoon)}
          {onBackup && <button type="button" role="menuitem" onClick={() => { setOpen(false); onBackup(); }} className="mt-1 flex min-h-[48px] w-full items-center gap-2 rounded-xl px-3 text-start"><DatabaseBackup className="h-5 w-5" aria-hidden="true" />النسخ الاحتياطي</button>}
          {onSignOut && <button type="button" role="menuitem" onClick={() => { setOpen(false); onSignOut(); }} className="mt-1 flex min-h-[48px] w-full items-center gap-2 rounded-xl px-3 text-start text-expense"><LogOut className="h-5 w-5" aria-hidden="true" />تسجيل خروج</button>}
          <p className="px-3 pb-1 pt-2 text-xs text-mute">{demo ? 'نسخة تجريبية: البيانات في الذاكرة بس.' : <>أسعار الصرف: <a className="underline" href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">Rates By Exchange Rate API</a></>}</p>
        </div>
      )}
    </div>
  );
}

export function App({ onSignOut, refreshRates, demo }: AppProps) {
  const app = useAppContext();
  const qc = useQueryClient();
  const toast = useToast();
  const sync = useSyncOptional();
  const [tab, setTab] = useState<'today' | 'history' | 'accounts' | 'analytics'>('today');
  const [sheet, setSheet] = useState<{ editing?: TxRow } | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const ctx = app.ctx;

  // keyboard shortcut for laptops: "n" opens a new transaction
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && !t.closest('input,textarea,select,[role=dialog]')) { e.preventDefault(); setSheet({}); }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  // refresh exchange rates once per session if the user holds foreign currencies
  const baseCurrency = ctx?.baseCurrency;
  const foreign = ctx ? [...new Set(ctx.accounts.map((a) => a.currencyCode))].filter((c) => c !== ctx.baseCurrency) : [];
  const foreignKey = foreign.join(',');
  useEffect(() => {
    if (!refreshRates || !baseCurrency || !foreignKey) return;
    void refreshRates(foreignKey.split(','), baseCurrency).then(() => qc.invalidateQueries({ queryKey: ['rates'] })).catch(() => undefined);
  }, [refreshRates, baseCurrency, foreignKey, qc]);

  const signOut = onSignOut && (() => {
    const st = sync?.engine.getStatus();
    if (st && st.pending + st.failed > 0) { toast.show({ text: `فيه ${st.pending + st.failed} عملية لسه ماتزامنتش. استنى لحد ما تتبعت (أو احذفها من حالة المزامنة) قبل ما تخرج، عشان ماتضيعش.`, tone: 'error' }, 9000); return; }
    if (qc.isMutating() > 0) { toast.show({ text: 'استنى لحظة لحد ما العمليات تتحفظ وبعدين اخرج.', tone: 'info' }); return; }
    void onSignOut();
  });

  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col">
      <header className="sticky top-0 z-30 flex items-center justify-between bg-bg/90 px-4 py-2 backdrop-blur">
        <h1 className="text-xl font-bold text-brand">مصاريفي</h1>
        <div className="flex items-center gap-1"><SyncBadge /><Menu onSignOut={signOut} onBackup={ctx ? () => setBackupOpen(true) : undefined} demo={demo} /></div>
      </header>
      <main className="flex-1 px-4 pb-32 pt-2">
        {app.isLoading ? <LoadingBlock label="جاري تحميل بياناتك" rows={4} />
          : app.error && !ctx ? <ErrorBox error={app.error} onRetry={app.refetch} />
          : !ctx ? <ErrorBox error={new Error('settings missing')} onRetry={app.refetch} />
          : tab === 'today' ? <HomeScreen ctx={ctx} onOpen={(r) => setSheet({ editing: r })} onAdd={() => setSheet({})} />
          : tab === 'history' ? <HistoryScreen ctx={ctx} onOpen={(r) => setSheet({ editing: r })} />
          : tab === 'accounts' ? <AccountsScreen ctx={ctx} {...(refreshRates ? { refreshRates } : {})} />
          : <AnalyticsScreen ctx={ctx} />}
      </main>

      <nav aria-label="التنقل" className="safe-b fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur">
        <div className="mx-auto grid max-w-2xl grid-cols-[1fr_1fr_5rem_1fr_1fr] items-end px-4 pt-1">
          <button type="button" aria-current={tab === 'today' ? 'page' : undefined} onClick={() => setTab('today')} className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-sm font-semibold ${tab === 'today' ? 'text-brand' : 'text-mute'}`}><Home className="h-6 w-6" aria-hidden="true" />اليوم</button>
          <button type="button" aria-current={tab === 'history' ? 'page' : undefined} onClick={() => setTab('history')} className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-sm font-semibold ${tab === 'history' ? 'text-brand' : 'text-mute'}`}><CalendarDays className="h-6 w-6" aria-hidden="true" />السجل</button>
          <div className="flex justify-center">
            <button type="button" aria-label="إضافة معاملة" title="إضافة معاملة (N)" disabled={!ctx} onClick={() => setSheet({})}
              className="-mt-8 grid h-16 w-16 place-items-center rounded-full bg-brand text-on-brand shadow-fab ring-4 ring-bg transition active:scale-95 disabled:opacity-40"><Plus className="h-9 w-9" strokeWidth={3} /></button>
          </div>
          <button type="button" aria-current={tab === 'accounts' ? 'page' : undefined} onClick={() => setTab('accounts')} className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-sm font-semibold ${tab === 'accounts' ? 'text-brand' : 'text-mute'}`}><Landmark className="h-6 w-6" aria-hidden="true" />المصادر</button>
          <button type="button" aria-current={tab === 'analytics' ? 'page' : undefined} onClick={() => setTab('analytics')} className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-sm font-semibold ${tab === 'analytics' ? 'text-brand' : 'text-mute'}`}><BarChart3 className="h-6 w-6" aria-hidden="true" />التحليلات</button>
        </div>
      </nav>

      {backupOpen && ctx && <BackupSheet ctx={ctx} onClose={() => setBackupOpen(false)} />}
      {sheet && ctx && <AddSheet ctx={ctx} editing={sheet.editing} onClose={() => setSheet(null)} />}
    </div>
  );
}

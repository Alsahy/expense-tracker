import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, History, RotateCcw, Upload } from 'lucide-react';
import { AppError, toAppError } from '@expense/shared';
import { Sheet } from '@/ui/Sheet';
import { useToast } from '@/ui/toast';
import { fmt } from '@/ui/money';
import { useServices } from '@/data/services';
import { useSyncOptional } from '@/sync/context';
import type { BackupMeta, RestoreMode, RestorePreview } from '@/api/repositories';
import type { FormCtx } from '../add/formLogic';
import { BackupFileError, KIND_AR, RESTORE_TABLES, STATUS_AR, TABLE_NAMES_AR, buildExportFile, chunk, downloadText, exportFileName, fmtSize, freshness, rowsFor, serializeBackup, transactionsCsv, verifyBackupText } from './backupLogic';

const CONFIRM_WORD = 'استرجاع';
const btn = 'inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl px-4 font-bold';

interface Plan { label: string; stage: string; mode: RestoreMode; preview: RestorePreview; keepUndo?: boolean }

function readFileText(f: File): Promise<string> {
  if (typeof f.text === 'function') return f.text();
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsText(f); });
}
const when = (iso: string) => new Date(iso).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * "النسخ الاحتياطي": Backup now, manual export, the list of backups, and a guarded restore.
 * Restore = pick a file (or a safety copy) -> verified here -> loaded into a private staging area -> DRY-RUN shows what changes
 * -> typed confirmation -> automatic safety copy -> apply. Nothing live is touched before the last step.
 */
export function BackupSheet({ ctx, onClose }: { ctx: FormCtx; onClose: () => void }) {
  const { repos, now } = useServices(); const toast = useToast(); const qc = useQueryClient(); const sync = useSyncOptional();
  const list = useQuery({ queryKey: ['backups'], queryFn: () => repos.backups.list(30), staleTime: 0 });
  const [busy, setBusy] = useState<null | 'export' | 'csv' | 'stage' | 'apply'>(null);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState<{ safetyId: string; preview: RestorePreview } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fresh = freshness(list.data ?? [], now());

  const fail = (e: unknown) => setError(e instanceof BackupFileError ? e.message : toAppError(e).messageAr);
  const pendingWrites = () => { const s = sync?.engine.getStatus(); return s ? s.pending + s.failed : 0; };

  // ------------------------------------------------------------------ backup now / exports
  async function backupNow() {
    setError(null); setBusy('export');
    try {
      const payload = await repos.backups.exportAll();
      const file = await buildExportFile(payload);
      downloadText(exportFileName(new Date(payload.taken_at)), serializeBackup(file));       // the local copy comes first: it never depends on anything else
      try { await repos.backups.requestBackup(); toast.show({ text: 'اتنزّلت نسخة على جهازك، واتطلبت نسخة على المستودع وGoogle (بتتنفذ خلال ساعة).', tone: 'success' }, 6000); }
      catch (e) { toast.show({ text: `اتنزّلت النسخة على جهازك، بس طلب النسخة السحابية فشل: ${toAppError(e).messageAr}`, tone: 'error' }, 8000); }
      void qc.invalidateQueries({ queryKey: ['backups'] });
    } catch (e) { fail(e); } finally { setBusy(null); }
  }
  async function exportCsv() {
    setError(null); setBusy('csv');
    try {
      const payload = await repos.backups.exportAll();
      downloadText(`transactions-${now().toISOString().slice(0, 10)}.csv`, transactionsCsv(payload, (c) => ctx.registry.digits(c)), 'text/csv');
      toast.show({ text: 'اتنزّل ملف المعاملات (CSV) — بيفتح في Excel.', tone: 'success' });
    } catch (e) { fail(e); } finally { setBusy(null); }
  }

  // ------------------------------------------------------------------ restore: stage + dry-run
  async function discard(stage: string) { await repos.backups.discard(stage).catch(() => undefined); }
  async function preparePlan(label: string, stage: string, mode: RestoreMode, keepUndo = false) {
    try { setPlan({ label, stage, mode, preview: await repos.backups.preview(stage, mode), keepUndo }); setConfirm(''); }
    catch (e) { await discard(stage); throw e; }
  }
  async function chooseFile(f: File | undefined) {
    if (!f) return; setError(null); setDone(null);
    if (pendingWrites() > 0) { setError('فيه عمليات لسه ماتزامنتش. استنى لحد ما تتبعت الأول، وبعدين استرجع.'); return; }
    setBusy('stage');
    try {
      const file = await verifyBackupText(await readFileText(f));
      if (file.manifest.users.length !== 1) throw new BackupFileError('الملف ده فيه أكتر من مستخدم. استخدم أداة الاسترجاع (CLI) من الـ Runbook.');
      const rows = rowsFor(file, file.manifest.users[0]!);
      const stage = await repos.backups.stageCreate({ ...file.manifest });
      try {
        for (const t of RESTORE_TABLES) for (const part of chunk(rows[t]!, 500)) {
          const kept = await repos.backups.stagePut(stage, t, part);
          if (kept !== part.length) throw new BackupFileError('النسخة دي مش بتاعة الحساب الحالي. سجّل بالحساب الصح أو استخدم نسخة من حسابك.');
        }
        await repos.backups.stageSeal(stage, Object.fromEntries(RESTORE_TABLES.map((t) => [t, rows[t]!.length])));
        await preparePlan(`${f.name} (${when(file.manifest.taken_at)})`, stage, 'replace');
      } catch (e) { await discard(stage); throw e; }
    } catch (e) { fail(e); } finally { setBusy(null); if (fileRef.current) fileRef.current.value = ''; }
  }
  async function fromSafety(m: BackupMeta) {
    setError(null); setDone(null);
    if (pendingWrites() > 0) { setError('فيه عمليات لسه ماتزامنتش. استنى لحد ما تتبعت الأول.'); return; }
    setBusy('stage');
    try { await preparePlan(`نسخة الأمان (${when(m.takenAt)})`, await repos.backups.stageFromSafety(m.id), 'replace', true); } catch (e) { fail(e); } finally { setBusy(null); }
  }
  async function changeMode(mode: RestoreMode) {
    if (!plan) return; setError(null); setBusy('stage');
    try { setPlan({ ...plan, mode, preview: await repos.backups.preview(plan.stage, mode) }); } catch (e) { fail(e); } finally { setBusy(null); }
  }
  async function cancel() { if (plan) await discard(plan.stage); setPlan(null); setConfirm(''); setError(null); }

  // ------------------------------------------------------------------ restore: apply (safety copy first, always)
  async function apply() {
    if (!plan || confirm.trim() !== CONFIRM_WORD) return; setError(null); setBusy('apply');
    try {
      const safetyId = await repos.backups.takeSafety();
      const preview = await repos.backups.apply(plan.stage, plan.mode, safetyId);
      setDone({ safetyId, preview }); setPlan(null); setConfirm('');
      await qc.invalidateQueries();                                         // every screen re-reads the restored data
      toast.show({ text: 'تم الاسترجاع. اتاخدت نسخة أمان قبله (تقدر تتراجع).', tone: 'success' }, 6000);
    } catch (e) {
      // "data changed after the safety copy" etc.: the staging copy is stale, start over
      if (AppError.is(e, 'safety_backup_required') || AppError.is(e, 'stage_not_found') || AppError.is(e, 'stage_not_ready')) { await discard(plan.stage); setPlan(null); }
      fail(e);
    } finally { setBusy(null); }
  }

  const diffs = plan ? RESTORE_TABLES.map((t) => [t, plan.preview.tables[t]] as const).filter(([, d]) => d && (d.inBackup > 0 || d.remove > 0)) : [];
  const moved = plan ? plan.preview.balances.filter((b) => b.beforeMinor !== b.afterMinor) : [];
  const tx = plan?.preview.tables.transactions;
  const canConfirm = confirm.trim() === CONFIRM_WORD && busy === null;

  return (
    <Sheet title="النسخ الاحتياطي" onClose={onClose} testId="backup-sheet">
      <div className="space-y-5">
        <div data-testid="backup-freshness" data-level={fresh.level} className={`flex items-start gap-2 rounded-xl p-3 text-sm font-semibold ${fresh.level === 'ok' ? 'bg-income/10 text-income' : 'bg-expense/10 text-expense'}`}>
          {fresh.level === 'ok' ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" /> : <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />}
          <span>{fresh.text}{fresh.at && <span className="block text-xs font-normal opacity-80">{when(fresh.at)}</span>}</span>
        </div>

        {error && <p role="alert" className="rounded-xl bg-expense/10 p-3 text-sm font-semibold text-expense">{error}</p>}

        {!plan && (
          <section className="space-y-2" aria-label="نسخ">
            <button type="button" onClick={backupNow} disabled={busy !== null} className={`${btn} w-full bg-brand text-on-brand disabled:opacity-50`}><Download className="h-5 w-5" aria-hidden="true" />{busy === 'export' ? 'جاري التجهيز…' : 'Backup الآن'}</button>
            <p className="text-xs text-mute">بينزّل ملف النسخة على جهازك فورًا، وبيطلب نسخة على المستودع الخاص وGoogle Drive (بتتنفذ خلال ساعة). متاح بدون انتظار لأي حاجة تانية.</p>
            <button type="button" onClick={exportCsv} disabled={busy !== null} className={`${btn} w-full ring-1 ring-line disabled:opacity-50`}><FileSpreadsheet className="h-5 w-5" aria-hidden="true" />{busy === 'csv' ? 'جاري التجهيز…' : 'تصدير المعاملات (CSV لـ Excel)'}</button>
          </section>
        )}

        {plan && (
          <section aria-label="معاينة الاسترجاع" data-testid="restore-preview" className="space-y-3 rounded-2xl bg-raised p-3">
            <h3 className="font-bold">معاينة (Dry-run) — لسه ماتغيّرش حاجة</h3>
            <p className="text-sm text-mute">المصدر: <span className="font-semibold text-fg">{plan.label}</span></p>
            <div role="radiogroup" aria-label="وضع الاسترجاع" className="grid grid-cols-2 gap-2">
              {([['replace', 'استرجاع كامل', 'زي النسخة بالظبط (اللي اتسجل بعدها بيتشال)'], ['merge', 'دمج', 'بيرجّع الناقص بس ومابيحذفش حاجة']] as const).map(([m, t, d]) => (
                <button key={m} type="button" role="radio" aria-checked={plan.mode === m} disabled={busy !== null} onClick={() => plan.mode !== m && void changeMode(m)}
                  className={`rounded-xl p-2 text-start ring-1 ${plan.mode === m ? 'bg-brand/15 ring-brand' : 'ring-line'}`}><span className="block font-bold">{t}</span><span className="block text-xs text-mute">{d}</span></button>
              ))}
            </div>
            {tx && (
              <p data-testid="tx-summary" className="rounded-xl bg-surface p-3 text-sm font-semibold">
                المعاملات: هيتضاف <b className="num">{tx.add + tx.revive}</b> · هيتحذف <b className="num">{tx.remove}</b> · هيتعدّل <b className="num">{tx.change}</b> · زي ما هي <b className="num">{tx.unchanged}</b>
              </p>
            )}
            <div className="overflow-x-auto"><table className="w-full text-sm" data-testid="diff-table">
              <thead><tr className="text-mute"><th className="p-1 text-start">الجدول</th><th className="p-1">نسخة</th><th className="p-1">يتضاف</th><th className="p-1">يرجع</th><th className="p-1">يتعدّل</th><th className="p-1">يتحذف</th></tr></thead>
              <tbody>{diffs.map(([t, d]) => <tr key={t} data-table={t} className="text-center"><th scope="row" className="p-1 text-start font-semibold">{TABLE_NAMES_AR[t]}</th><td className="num p-1">{d!.inBackup}</td><td className="num p-1">{d!.add}</td><td className="num p-1">{d!.revive}</td><td className="num p-1">{d!.change}</td><td className="num p-1">{d!.remove}</td></tr>)}</tbody>
            </table></div>
            <div data-testid="balance-diff">
              <p className="mb-1 text-sm font-bold">{moved.length ? 'الأرصدة اللي هتتغيّر' : 'الأرصدة: مفيش أي تغيير'}</p>
              <ul className="space-y-1 text-sm">{moved.map((b) => <li key={b.accountId} className="flex items-center justify-between gap-2"><span>{b.name}</span><span className="num" dir="ltr">{fmt(b.beforeMinor, b.currencyCode, ctx.registry)} → {fmt(b.afterMinor, b.currencyCode, ctx.registry)}</span></li>)}</ul>
            </div>
            <label className="block"><span className="mb-1 block text-sm font-semibold">للتأكيد اكتب «{CONFIRM_WORD}»</span>
              <input value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="كلمة التأكيد" autoComplete="off" className="h-12 w-full rounded-xl border border-line bg-bg px-3 text-lg" /></label>
            <p className="text-xs text-mute">قبل التنفيذ بتتاخد نسخة أمان تلقائية من بياناتك الحالية، وتقدر تتراجع بعد الاسترجاع.</p>
            <div className="flex gap-2">
              <button type="button" onClick={apply} disabled={!canConfirm} className={`${btn} flex-1 bg-expense text-white disabled:opacity-40`}>{busy === 'apply' ? 'جاري الاسترجاع…' : 'نفّذ الاسترجاع'}</button>
              <button type="button" onClick={cancel} disabled={busy === 'apply'} className={`${btn} ring-1 ring-line`}>إلغاء</button>
            </div>
          </section>
        )}

        {done && (
          <section data-testid="restore-done" className="space-y-2 rounded-2xl bg-income/10 p-3">
            <p className="flex items-center gap-2 font-bold text-income"><CheckCircle2 className="h-5 w-5" aria-hidden="true" />تم الاسترجاع</p>
            <p className="text-sm">اتضاف/اترجع <b className="num">{(done.preview.tables.transactions?.add ?? 0) + (done.preview.tables.transactions?.revive ?? 0)}</b> معاملة، واتشال <b className="num">{done.preview.tables.transactions?.remove ?? 0}</b>. راجع الأرصدة في «المصادر».</p>
            <button type="button" onClick={() => { const m = list.data?.find((b) => b.id === done.safetyId); if (m) void fromSafety(m); else void fromSafety({ id: done.safetyId, takenAt: now().toISOString() } as BackupMeta); }} className={`${btn} ring-1 ring-line`}><RotateCcw className="h-5 w-5" aria-hidden="true" />تراجع عن الاسترجاع</button>
          </section>
        )}

        {!plan && (
          <section aria-label="استرجاع من ملف" className="space-y-2">
            <h3 className="font-bold">استرجاع</h3>
            <input ref={fileRef} type="file" accept=".json,application/json" aria-label="ملف النسخة" data-testid="restore-file" className="sr-only" onChange={(e) => void chooseFile(e.target.files?.[0])} />
            <button type="button" onClick={() => fileRef.current?.click()} disabled={busy !== null} className={`${btn} w-full ring-1 ring-line disabled:opacity-50`}><Upload className="h-5 w-5" aria-hidden="true" />{busy === 'stage' ? 'جاري الفحص…' : 'استرجاع من ملف نسخة'}</button>
            <p className="text-xs text-mute">اختار ملف نسخة (من زر Backup الآن، أو من مستودع النسخ / Google Drive). الملف بيتفحص (checksum) وبتشوف الفروقات قبل أي تغيير.</p>
          </section>
        )}

        <section aria-label="النسخ السابقة">
          <h3 className="mb-2 flex items-center gap-2 font-bold"><History className="h-5 w-5" aria-hidden="true" />النسخ السابقة</h3>
          {list.isLoading ? <p className="text-sm text-mute">جاري التحميل…</p> : list.error ? <p role="alert" className="text-sm text-expense">{toAppError(list.error).messageAr}</p>
            : !list.data?.length ? <p className="text-sm text-mute" data-testid="no-backups">مفيش نسخ لسه.</p>
            : <ul className="space-y-2" data-testid="backup-list">{list.data.map((b) => (
              <li key={b.id} data-kind={b.kind} data-status={b.status} className="rounded-xl bg-raised p-3 text-sm">
                <div className="flex items-center justify-between gap-2"><span className="font-bold">{KIND_AR[b.kind]}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${b.status === 'success' ? 'bg-income/15 text-income' : b.status === 'failed' ? 'bg-expense/15 text-expense' : 'bg-line text-mute'}`}>{STATUS_AR[b.status] ?? b.status}</span></div>
                <p className="text-xs text-mute">{when(b.takenAt)}{b.sizeBytes ? ` · ${fmtSize(b.sizeBytes)}` : ''}{b.rowCounts.transactions !== undefined ? ` · ${b.rowCounts.transactions} معاملة` : ''}</p>
                {b.checksum && <p className="num truncate text-xs text-mute" dir="ltr" title={b.checksum}>sha256 {b.checksum.slice(0, 16)}…</p>}
                {b.error && <p className="text-xs text-expense">{b.error}</p>}
                {b.kind === 'pre_restore' && b.status === 'success' && !plan && <button type="button" onClick={() => void fromSafety(b)} disabled={busy !== null} className="mt-2 inline-flex min-h-[40px] items-center gap-1 rounded-lg px-3 text-xs font-bold ring-1 ring-line"><RotateCcw className="h-4 w-4" aria-hidden="true" />استرجاع نسخة الأمان دي</button>}
              </li>))}</ul>}
        </section>
      </div>
    </Sheet>
  );
}

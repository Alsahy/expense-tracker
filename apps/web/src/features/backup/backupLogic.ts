import type { BackupKind, BackupMeta, ExportPayload } from '@/api/repositories';

/** Restorable tables, parents first (must match app_private.bk_tables() in SQL and scripts/backup/tables.ts; a test checks it). */
export const RESTORE_TABLES = ['user_settings', 'account_types', 'user_currencies', 'accounts', 'categories', 'exchange_rates', 'category_budgets', 'transactions'] as const;
export const TABLE_NAMES_AR: Record<string, string> = { user_settings: 'الإعدادات', account_types: 'أنواع الحسابات', user_currencies: 'العملات', accounts: 'الحسابات', categories: 'التصنيفات', exchange_rates: 'أسعار الصرف', category_budgets: 'الميزانيات', transactions: 'المعاملات' };
type Row = Record<string, unknown>;

/** same file format as the backup job (scripts/backup/format.ts): a file made here can be restored by the CLI and the other way round */
export interface BackupFile {
  manifest: { format: 1; app: 'expense-tracker'; kind: BackupKind; taken_at: string; schema_version: string | null; row_counts: Record<string, number>; users: string[];
    per_user: Record<string, { row_counts: Record<string, number>; max_seq: number }>; tables_sha256: string };
  tables: Record<string, Row[]>;
}

export class BackupFileError extends Error { constructor(message: string) { super(message); this.name = 'BackupFileError'; } }

export function canonicalize(v: unknown): string {
  const sort = (x: unknown): unknown => Array.isArray(x) ? x.map(sort)
    : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, sort((x as Record<string, unknown>)[k])])) : x;
  return JSON.stringify(sort(v));
}
export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const p2 = (n: number) => String(n).padStart(2, '0');
export const exportFileName = (d: Date) => `backup-${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}_${p2(d.getUTCHours())}-${p2(d.getUTCMinutes())}-${p2(d.getUTCSeconds())}Z.json`;

export async function buildExportFile(p: ExportPayload): Promise<BackupFile> {
  const tables: Record<string, Row[]> = {};
  for (const t of RESTORE_TABLES) tables[t] = p.tables[t] ?? [];
  const row_counts = Object.fromEntries(RESTORE_TABLES.map((t) => [t, tables[t]!.length]));
  return {
    manifest: { format: 1, app: 'expense-tracker', kind: 'manual', taken_at: p.taken_at, schema_version: null, row_counts, users: [p.user_id],
      per_user: { [p.user_id]: { row_counts, max_seq: p.max_seq } }, tables_sha256: await sha256Hex(canonicalize(tables)) },
    tables,
  };
}
export const serializeBackup = (f: BackupFile): string => canonicalize(f);

/** a file is trusted only if it is complete AND its data checksum matches the manifest */
export async function verifyBackupText(text: string): Promise<BackupFile> {
  let raw: Partial<BackupFile> | null;
  try { raw = JSON.parse(text) as Partial<BackupFile>; } catch { throw new BackupFileError('الملف مش نسخة سليمة (JSON مقطوع أو تالف).'); }
  if (!raw || typeof raw !== 'object' || !raw.manifest || !raw.tables) throw new BackupFileError('الملف مش نسخة احتياطية من التطبيق.');
  if (raw.manifest.format !== 1 || raw.manifest.app !== 'expense-tracker') throw new BackupFileError('صيغة النسخة مش مدعومة.');
  for (const t of RESTORE_TABLES) if (!Array.isArray(raw.tables[t])) throw new BackupFileError(`الجدول ${TABLE_NAMES_AR[t]} ناقص في النسخة.`);
  for (const [t, n] of Object.entries(raw.manifest.row_counts ?? {})) if ((raw.tables[t]?.length ?? 0) !== n) throw new BackupFileError('عدد الصفوف مش مطابق للنسخة: الملف اتقطع أو اتعدّل.');
  if ((await sha256Hex(canonicalize(raw.tables))) !== raw.manifest.tables_sha256) throw new BackupFileError('الـ checksum مش مطابق: محتوى النسخة اتغيّر أو اتلف. ماتستخدمهاش.');
  return raw as BackupFile;
}

/** the rows of one user (a job backup may hold several users; the app only ever sends its own) */
export const rowsFor = (f: BackupFile, userId: string): Record<string, Row[]> =>
  Object.fromEntries(RESTORE_TABLES.map((t) => [t, (f.tables[t] ?? []).filter((r) => r.user_id === userId)]));
export const chunk = <T,>(a: T[], n: number): T[][] => { const out: T[][] = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };

// ---------------------------------------------------------------- list / freshness
export const KIND_AR: Record<BackupKind, string> = { daily: 'يومية', monthly: 'شهرية', manual: 'يدوية', pre_restore: 'أمان قبل استرجاع' };
export const STATUS_AR: Record<string, string> = { requested: 'مطلوبة (مستنية الـ job)', running: 'شغّالة', success: 'تمت', failed: 'فشلت' };

export type Freshness = { level: 'ok' | 'warn' | 'none'; text: string; at: string | null };
/** the newest successful off-site backup (job or requested); safety copies don't count */
export function freshness(list: readonly BackupMeta[], now: Date): Freshness {
  const ok = list.filter((b) => b.status === 'success' && b.kind !== 'pre_restore').sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1))[0];
  if (!ok) return { level: 'none', text: 'لسه مفيش نسخة احتياطية ناجحة.', at: null };
  const hours = (now.getTime() - new Date(ok.takenAt).getTime()) / 3_600_000;
  if (hours > 36) return { level: 'warn', text: `آخر نسخة ناجحة من ${Math.floor(hours / 24)} يوم: راجع الـ job (ممكن يكون فشل).`, at: ok.takenAt };
  return { level: 'ok', text: hours < 1 ? 'آخر نسخة ناجحة: من أقل من ساعة.' : hours < 24 ? `آخر نسخة ناجحة: من ${Math.floor(hours)} ساعة.` : 'آخر نسخة ناجحة: من أمس.', at: ok.takenAt };
}
export const fmtSize = (n: number | null) => (n === null ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

// ---------------------------------------------------------------- manual CSV export (transactions, readable)
/** same rule as scripts/backup/csv.ts: text that a spreadsheet would run as a formula (= + - @ tab CR) gets a leading apostrophe */
const safeText = (s: string): string => (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s);
const cell = (v: unknown): string => { const s = v === null || v === undefined ? '' : safeText(String(v)); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export function transactionsCsv(p: ExportPayload, digitsOf: (currency: string) => number): string {
  const name = (t: string, id: unknown) => String(p.tables[t]?.find((r) => r.id === id)?.name ?? '');
  const money = (minor: unknown, cur: string) => { const d = digitsOf(cur); return (Number(minor) / 10 ** d).toFixed(d); };
  const head = ['التاريخ', 'النوع', 'المبلغ', 'العملة', 'من حساب', 'إلى حساب', 'التصنيف', 'ملاحظة', 'مبلغ التحويل المستلم', 'رسوم', 'محذوفة', 'id'];
  const kind: Record<string, string> = { income: 'دخل', expense: 'مصروف', transfer: 'تحويل' };
  const rows = [...(p.tables.transactions ?? [])].sort((a, b) => String(b.occurred_on).localeCompare(String(a.occurred_on)) || String(a.id).localeCompare(String(b.id)));
  const lines = rows.map((r) => {
    const cur = String(r.currency_code); const toCur = String(p.tables.accounts?.find((a) => a.id === r.to_account_id)?.currency_code ?? cur);
    return [r.occurred_on, kind[String(r.kind)] ?? r.kind, money(r.amount_minor, cur), cur, name('accounts', r.account_id), name('accounts', r.to_account_id), name('categories', r.category_id), r.note,
      r.to_amount_minor == null ? '' : money(r.to_amount_minor, toCur), Number(r.fee_minor) ? money(r.fee_minor, cur) : '', r.deleted_at ? 'نعم' : '', r.id].map(cell).join(',');
  });
  return '﻿' + [head.join(','), ...lines].join('\r\n') + '\r\n';
}

/** save text as a file on the device (works offline: nothing is uploaded) */
export function downloadText(filename: string, text: string, mime = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

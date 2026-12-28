import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { BackupError, sha256, stamp, verifyBackup, type BackupFile, type Row } from './format';
import { pickBackupAt, readIndex, type IndexEntry } from './layout';
import type { DataSource } from './source';
import { RESTORE_TABLES } from './tables';

export type Mode = 'replace' | 'merge';
export interface TableDiff { in_backup: number; add: number; revive: number; change: number; remove: number; unchanged: number }
export interface BalanceDiff { account_id: string; name: string; currency_code: string; before_minor: number; after_minor: number }
export interface Preview { mode: Mode; tables: Record<string, TableDiff>; balances: BalanceDiff[]; dry_run?: boolean; safety_backup_id?: string }

/** read a backup file and prove it is intact: file sha256 vs its .sha256 sidecar (if present), then manifest counts + data checksum */
export function loadBackupFromFile(path: string): BackupFile {
  const text = readFileSync(path, 'utf8');
  const side = `${path}.sha256`;
  if (existsSync(side)) {
    const want = readFileSync(side, 'utf8').trim().split(/\s+/)[0];
    if (want !== sha256(text)) throw new BackupError('backup_corrupt', `ملف ${path} الـ sha256 بتاعه مش مطابق للـ .sha256 المرفق: الملف اتعدّل أو اتلف.`);
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new BackupError('backup_corrupt', 'الملف مش JSON سليم (ممكن يكون مقطوع).'); }
  return verifyBackup(raw);
}

export function usersIn(b: BackupFile): string[] { return b.manifest.users; }

/** rows of one user, per restorable table */
export function userRows(b: BackupFile, userId: string): Record<string, Row[]> {
  return Object.fromEntries(RESTORE_TABLES.map((t) => [t, (b.tables[t] ?? []).filter((r) => r.user_id === userId)]));
}

/** load a backup into a private staging area in the database (nothing live is touched) and seal it with the expected counts */
export async function stageUser(src: DataSource, b: BackupFile, userId: string, chunk = 500): Promise<string> {
  if (!b.manifest.users.includes(userId)) throw new BackupError('backup_incomplete', `المستخدم ${userId} مش موجود في النسخة دي.`);
  const rows = userRows(b, userId);
  const stage = await src.rpc<string>('bk_stage_create', { p_source: { ...b.manifest, tables_sha256: b.manifest.tables_sha256 }, p_user: userId });
  try {
    for (const t of RESTORE_TABLES) for (let i = 0; i < rows[t]!.length; i += chunk) await src.rpc('bk_stage_put', { p_stage: stage, p_table: t, p_rows: rows[t]!.slice(i, i + chunk), p_user: userId });
    await src.rpc('bk_stage_seal', { p_stage: stage, p_expected: Object.fromEntries(RESTORE_TABLES.map((t) => [t, rows[t]!.length])), p_user: userId });
  } catch (e) { await src.rpc('bk_discard', { p_stage: stage, p_user: userId }).catch(() => undefined); throw e; }
  return stage;
}

/** dry-run: what WOULD change. Rolls back inside the database; nothing is modified. */
export async function previewRestore(src: DataSource, b: BackupFile, userId: string, mode: Mode = 'replace'): Promise<Preview> {
  const stage = await stageUser(src, b, userId);
  try { return await src.rpc<Preview>('bk_preview', { p_stage: stage, p_mode: mode, p_user: userId }); }
  finally { await src.rpc('bk_discard', { p_stage: stage, p_user: userId }).catch(() => undefined); }
}

export interface RestoreOptions { mode?: Mode; safetyDir?: string; now?: Date }
export interface RestoreResult extends Preview { safety_file: string | null }

/**
 * The real restore. Order matters:
 *  1. stage + preview (nothing changed yet)
 *  2. SAFETY BACKUP of the current data: in the database (bk_take_safety) AND as a local file (so it survives even a database loss)
 *  3. apply (the database itself refuses if step 2 is missing, stale, or the data changed after it)
 */
export async function restoreUser(src: DataSource, b: BackupFile, userId: string, o: RestoreOptions = {}): Promise<RestoreResult> {
  const mode = o.mode ?? 'replace'; const now = o.now ?? new Date();
  const stage = await stageUser(src, b, userId);
  try {
    await src.rpc('bk_preview', { p_stage: stage, p_mode: mode, p_user: userId });          // fail early on conflicts, before anything is written
    const safety = await src.rpc<string>('bk_take_safety', { p_user: userId });
    let file: string | null = null;
    if (o.safetyDir) {
      const snap = await src.rpc<Record<string, unknown>>('bk_export', { p_user: userId });
      file = join(resolve(o.safetyDir), `pre-restore-${userId.slice(0, 8)}-${stamp(now)}.json`);
      mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(snap));
    }
    const res = await src.rpc<Preview>('bk_apply', { p_stage: stage, p_mode: mode, p_safety: safety, p_user: userId });
    return { ...res, safety_backup_id: safety, safety_file: file };
  } catch (e) { await src.rpc('bk_discard', { p_stage: stage, p_user: userId }).catch(() => undefined); throw e; }
}

/** undo the last restore: load the safety copy back and apply it (it takes its own new safety copy first) */
export async function undoRestore(src: DataSource, userId: string, safetyId: string): Promise<Preview> {
  const stage = await src.rpc<string>('bk_stage_from_safety', { p_meta: safetyId, p_user: userId });
  try {
    const safety = await src.rpc<string>('bk_take_safety', { p_user: userId });
    return await src.rpc<Preview>('bk_apply', { p_stage: stage, p_mode: 'replace', p_safety: safety, p_user: userId });
  } catch (e) { await src.rpc('bk_discard', { p_stage: stage, p_user: userId }).catch(() => undefined); throw e; }
}

/** point-in-time: the newest backup taken at or before `at` */
export function pickForDate(repoDir: string, at: Date): IndexEntry | null { return pickBackupAt(readIndex(repoDir), at); }

// ------------------------------------------------------------------ Arabic report
const NAMES: Record<string, string> = { user_settings: 'الإعدادات', account_types: 'أنواع الحسابات', user_currencies: 'العملات', accounts: 'الحسابات', categories: 'التصنيفات', exchange_rates: 'أسعار الصرف', category_budgets: 'الميزانيات', transactions: 'المعاملات' };
export function formatPreview(p: Preview): string {
  const L = [`الوضع: ${p.mode === 'replace' ? 'استرجاع كامل (replace)' : 'دمج (merge)'}`, 'الجدول              | في النسخة | هيتضاف | هيرجع | هيتعدّل | هيتحذف | زي ما هو'];
  for (const t of RESTORE_TABLES) { const d = p.tables[t]; if (d) L.push(`${(NAMES[t] ?? t).padEnd(20)}| ${[d.in_backup, d.add, d.revive, d.change, d.remove, d.unchanged].map((n) => String(n).padStart(8)).join(' | ')}`); }
  const moved = p.balances.filter((x) => x.before_minor !== x.after_minor);
  L.push('', moved.length ? 'الأرصدة اللي هتتغيّر (بالوحدة الصغرى):' : 'الأرصدة: مفيش أي تغيير.');
  for (const x of moved) L.push(`  ${x.name} (${x.currency_code}): ${x.before_minor} ← ${x.after_minor}`);
  return L.join('\n');
}

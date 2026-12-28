import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { csvFiles } from './csv';
import { backupFileName, monthlyFileName, parseStamp, serialize, sha256, stamp, type BackupFile, type BackupKind } from './format';
import { monthlyExists, planDailyRetention } from './retention';

/**
 * Folder layout of the private backup repository:
 *   daily/backup-<stamp>.json (+ .sha256)  and  daily/csv/backup-<stamp>/<table>.csv   -> newest 30 kept
 *   monthly/backup-YYYY-MM.json (+ .sha256)                                              -> permanent
 *   manual/backup-<stamp>.json                                                           -> newest 20 kept
 *   index.json                                                                           -> list used by the restore tool
 */
export interface IndexEntry { file: string; kind: BackupKind; taken_at: string; sha256: string; size_bytes: number; row_counts: Record<string, number>; users: number }

export interface WriteResult { written: string[]; removed: string[]; fileSha256: string; sizeBytes: number; json: string }

const ensure = (d: string) => mkdirSync(d, { recursive: true });

export function writeBackupToDir(root: string, backup: BackupFile, now: Date, opts: { keepDaily?: number; keepManual?: number } = {}): WriteResult {
  const kind = backup.manifest.kind;
  const json = serialize(backup); const digest = sha256(json); const size = Buffer.byteLength(json);
  const name = backupFileName(now); const written: string[] = []; const removed: string[] = [];
  const put = (rel: string, data: string) => { const p = join(root, rel); ensure(join(p, '..')); writeFileSync(p, data); written.push(rel); };

  const folder = kind === 'manual' ? 'manual' : 'daily';
  put(`${folder}/${name}`, json); put(`${folder}/${name}.sha256`, `${digest}  ${name}\n`);
  if (kind !== 'manual') for (const [f, text] of Object.entries(csvFiles(backup.tables))) put(`daily/csv/backup-${stamp(now)}/${f}`, text);

  // permanent monthly copy: the first backup of each month is promoted
  const monthlyDir = join(root, 'monthly');
  const existingMonthly = existsSync(monthlyDir) ? readdirSync(monthlyDir) : [];
  if (kind === 'daily' && !monthlyExists(existingMonthly, now)) {
    const mname = monthlyFileName(now); put(`monthly/${mname}`, json); put(`monthly/${mname}.sha256`, `${digest}  ${mname}\n`);
  }

  // retention (only daily/manual; monthly is never pruned)
  for (const [dir, keep] of [['daily', opts.keepDaily ?? 30], ['manual', opts.keepManual ?? 20]] as const) {
    const d = join(root, dir); if (!existsSync(d)) continue;
    for (const old of planDailyRetention(readdirSync(d), keep).remove) {
      for (const rel of [`${dir}/${old}`, `${dir}/${old}.sha256`]) { rmSync(join(root, rel), { force: true }); removed.push(rel); }
      rmSync(join(root, `${dir}/csv/${old.replace(/\.json$/, '')}`), { recursive: true, force: true });
    }
  }
  writeIndex(root);
  return { written, removed, fileSha256: digest, sizeBytes: size, json };
}

export function writeIndex(root: string): IndexEntry[] {
  const entries: IndexEntry[] = [];
  for (const dir of ['daily', 'monthly', 'manual']) {
    const d = join(root, dir); if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((x) => x.endsWith('.json')).sort()) {
      const text = readFileSync(join(d, f), 'utf8');
      try {
        const m = (JSON.parse(text) as BackupFile).manifest;
        entries.push({ file: `${dir}/${f}`, kind: m.kind, taken_at: m.taken_at, sha256: sha256(text), size_bytes: Buffer.byteLength(text), row_counts: m.row_counts, users: m.users.length });
      } catch { /* a broken file is simply not listed */ }
    }
  }
  entries.sort((a, b) => (a.taken_at < b.taken_at ? 1 : -1));
  writeFileSync(join(root, 'index.json'), JSON.stringify(entries, null, 2) + '\n');
  return entries;
}

export const readIndex = (root: string): IndexEntry[] => (existsSync(join(root, 'index.json')) ? (JSON.parse(readFileSync(join(root, 'index.json'), 'utf8')) as IndexEntry[]) : writeIndex(root));

/** last backup taken at or before `at` (point in time, limited to the backups that exist) */
export function pickBackupAt(entries: IndexEntry[], at: Date): IndexEntry | null {
  return entries.filter((e) => new Date(e.taken_at) <= at).sort((a, b) => (a.taken_at < b.taken_at ? 1 : -1))[0] ?? null;
}
export const parseFileDate = (file: string): Date | null => parseStamp(file.split('/').pop() ?? '');

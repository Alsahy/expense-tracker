import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { dumpAll } from './dump';
import { backupFileName, monthlyFileName, verifyBackup, type BackupKind } from './format';
import { googleFromEnv, type Google } from './google';
import { writeBackupToDir } from './layout';
import { recordFailure, recordSuccess } from './meta';
import { supabaseSource, type DataSource } from './source';

export interface RunDeps {
  src: DataSource;
  /** folder of the PRIVATE backup repository (already checked out). Required: it is destination #1. */
  repoDir: string;
  google?: Google | null;
  /** commit + push of repoDir. Production: gitPublish. Tests: a spy. */
  publish?: (dir: string, message: string) => void;
  now?: Date;
  kind?: BackupKind;
  /** watcher mode: do nothing unless somebody pressed "Backup الآن" (a backups_meta row with status=requested) */
  onlyIfRequested?: boolean;
  schemaVersion?: string | null;
}
export interface RunResult { skipped: boolean; file?: string; sha256?: string; destinations: Record<string, 'ok' | string>; written?: string[]; removed?: string[] }

export async function runBackup(d: RunDeps): Promise<RunResult> {
  const now = d.now ?? new Date(); const kind: BackupKind = d.kind ?? 'daily';
  if (d.onlyIfRequested && (await d.src.select('backups_meta', { status: 'requested' })).length === 0) return { skipped: true, destinations: {} };
  try {
    const backup = verifyBackup(await dumpAll(d.src, { kind, now, schemaVersion: d.schemaVersion }));   // never ship a file we cannot verify ourselves
    mkdirSync(d.repoDir, { recursive: true });
    const w = writeBackupToDir(d.repoDir, backup, now);
    const name = backupFileName(now); const folder = kind === 'manual' ? 'manual' : 'daily';
    const dest: Record<string, 'ok' | string> = { repo: 'ok' }; const errors: string[] = [];
    const storage: Record<string, unknown> = { repo: `${folder}/${name}` };

    try { (d.publish ?? gitPublish)(d.repoDir, `backup ${kind} ${now.toISOString()}`); } catch (e) { dest.repo = msg(e); errors.push(`repo: ${msg(e)}`); }

    if (d.google) {
      dest.google = 'ok';
      try {
        const up = await d.google.uploadFile(name, w.json); storage.drive_file_id = up.id;
        if (w.written.some((p) => p.startsWith('monthly/') && p.endsWith('.json'))) await d.google.uploadFile(monthlyFileName(now), w.json);
        const sheet = await d.google.createSheet(name.replace(/\.json$/, ''), backup.tables); storage.sheet_id = sheet.id; storage.sheet_url = sheet.url;
        await d.google.prune(30);
      } catch (e) { dest.google = msg(e); errors.push(`google: ${msg(e)}`); }
    } else dest.google = 'skipped (not configured)';

    if (errors.length) throw new Error(errors.join(' | '));
    await recordSuccess(d.src, backup, kind, { fileSha256: w.fileSha256, sizeBytes: w.sizeBytes, path: `${folder}/${name}`, storage }, now);
    return { skipped: false, file: `${folder}/${name}`, sha256: w.fileSha256, destinations: dest, written: w.written, removed: w.removed };
  } catch (e) {
    await recordFailure(d.src, kind, e, now);
    throw e;
  }
}
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function gitPublish(dir: string, message: string): void {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString();
  git('config', 'user.name', 'backup-bot'); git('config', 'user.email', 'backup-bot@users.noreply.github.com');
  git('add', '-A');
  if (!git('status', '--porcelain').trim()) return;
  git('commit', '-m', message);
  try { git('push'); } catch { git('pull', '--rebase'); git('push'); }
}

async function main() {
  const env = process.env;
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`المتغير ${k} مش متظبط (GitHub Secret ناقص).`); return v; };
  const repoDir = resolve(env.BACKUP_REPO_DIR ?? 'backup-repo');
  if (!existsSync(repoDir)) throw new Error(`مجلد مستودع النسخ (${repoDir}) مش موجود: الـ workflow لازم يعمله checkout الأول.`);
  const kind = (env.BACKUP_KIND as BackupKind | undefined) ?? 'daily';
  const r = await runBackup({ src: supabaseSource(need('SUPABASE_URL'), need('SUPABASE_SERVICE_ROLE_KEY')), repoDir, google: googleFromEnv(env), kind, onlyIfRequested: env.ONLY_IF_REQUESTED === '1' });
  console.log(r.skipped ? 'مفيش طلبات Backup — تخطّي.' : `✓ ${r.file}  sha256=${r.sha256}  ${JSON.stringify(r.destinations)}`);
}
if (process.argv[1] && /backup[\\/]run\.(ts|js)$/.test(process.argv[1])) main().catch((e) => { console.error(`✗ فشل الـ Backup: ${msg(e)}`); process.exit(1); });

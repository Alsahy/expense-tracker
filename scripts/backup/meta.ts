import type { BackupFile, BackupKind } from './format';
import type { DataSource } from './source';

export interface Proof { fileSha256: string; sizeBytes: number; path: string; storage: Record<string, unknown> }

/** record the backup in backups_meta: one row per user (what the app's backup screen shows) */
export async function recordSuccess(src: DataSource, backup: BackupFile, kind: BackupKind, proof: Proof, now: Date): Promise<void> {
  const requested = await src.select('backups_meta', { status: 'requested' });
  const served = new Set<string>();
  for (const r of requested) {
    const u = String(r.user_id); const pu = backup.manifest.per_user[u];
    if (!pu) continue;                                    // a user without data yet: leave it for the next run
    await src.update('backups_meta', { id: r.id }, { status: 'success', finished_at: now.toISOString(), size_bytes: proof.sizeBytes, checksum_sha256: proof.fileSha256,
      path: proof.path, storage: proof.storage, row_counts: pu.row_counts, error: null });
    served.add(u);
  }
  for (const u of backup.manifest.users) {
    if (kind === 'manual' && served.has(u)) continue;
    await src.insert('backups_meta', { user_id: u, kind, status: 'success', taken_at: backup.manifest.taken_at, finished_at: now.toISOString(), size_bytes: proof.sizeBytes,
      checksum_sha256: proof.fileSha256, path: proof.path, storage: { ...proof.storage, max_seq: backup.manifest.per_user[u]?.max_seq ?? 0 }, row_counts: backup.manifest.per_user[u]?.row_counts ?? {} });
  }
}

/** a failed run is visible in the app too (best effort: it needs the database to be reachable) */
export async function recordFailure(src: DataSource, kind: BackupKind, error: unknown, now: Date): Promise<void> {
  try {
    const users = [...new Set((await src.fetchAll('user_settings')).map((r) => String(r.user_id)))];
    const msg = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    for (const u of users) await src.insert('backups_meta', { user_id: u, kind, status: 'failed', taken_at: now.toISOString(), finished_at: now.toISOString(), error: msg });
  } catch { /* the original error is what matters */ }
}

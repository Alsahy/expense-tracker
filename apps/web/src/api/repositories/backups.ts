import { Db, callRpc, guard, nullableNum, num, str, unwrap } from './base';

export type BackupKind = 'daily' | 'monthly' | 'manual' | 'pre_restore';
export type BackupStatus = 'requested' | 'running' | 'success' | 'failed';
export interface BackupMeta {
  id: string; kind: BackupKind; status: BackupStatus; takenAt: string; finishedAt: string | null; sizeBytes: number | null;
  checksum: string | null; rowCounts: Record<string, number>; error: string | null; path: string | null;
}
export type RestoreMode = 'replace' | 'merge';
export interface TableDiff { inBackup: number; add: number; revive: number; change: number; remove: number; unchanged: number }
export interface RestorePreview {
  mode: RestoreMode; tables: Record<string, TableDiff>;
  balances: { accountId: string; name: string; currencyCode: string; beforeMinor: number; afterMinor: number }[];
}
/** what `bk_export` returns: every restorable table of THIS user */
export interface ExportPayload { format: 1; user_id: string; taken_at: string; max_seq: number; row_counts: Record<string, number>; tables: Record<string, Record<string, unknown>[]> }
type Row = Record<string, unknown>;

const mapMeta = (r: Row): BackupMeta => ({
  id: String(r.id), kind: r.kind as BackupKind, status: r.status as BackupStatus, takenAt: String(r.taken_at), finishedAt: str(r.finished_at),
  sizeBytes: nullableNum(r.size_bytes), checksum: str(r.checksum_sha256), rowCounts: (r.row_counts as Record<string, number>) ?? {}, error: str(r.error), path: str(r.path),
});
const mapDiff = (d: Row): TableDiff => ({ inBackup: num(d.in_backup), add: num(d.add), revive: num(d.revive), change: num(d.change), remove: num(d.remove), unchanged: num(d.unchanged) });
const mapPreview = (r: Row): RestorePreview => ({
  mode: r.mode as RestoreMode,
  tables: Object.fromEntries(Object.entries((r.tables as Record<string, Row>) ?? {}).map(([t, d]) => [t, mapDiff(d)])),
  balances: ((r.balances as Row[]) ?? []).map((b) => ({ accountId: String(b.account_id), name: String(b.name), currencyCode: String(b.currency_code), beforeMinor: num(b.before_minor), afterMinor: num(b.after_minor) })),
});

export function createBackupsRepo(db: Db) {
  return {
    /** my backups, newest first (written by the backup job with the service role; read-only here) */
    list: (limit = 30): Promise<BackupMeta[]> => guard(async () =>
      (unwrap(await db.from('backups_meta').select('id,kind,status,taken_at,finished_at,size_bytes,checksum_sha256,path,row_counts,error').order('taken_at', { ascending: false }).limit(limit)) as Row[]).map(mapMeta)),
    /** "Backup الآن": asks the backup job for an off-site copy (the hourly watcher picks it up) */
    requestBackup: (): Promise<void> => guard(async () => { unwrap(await db.from('backups_meta').insert({ kind: 'manual', status: 'requested' }).select('id').single()); }),
    exportAll: (): Promise<ExportPayload> => guard(async () => (await callRpc<ExportPayload>(db, 'bk_export')) as ExportPayload),
    stageCreate: (source: Record<string, unknown>): Promise<string> => guard(async () => String(await callRpc<string>(db, 'bk_stage_create', { p_source: source }))),
    stagePut: (stage: string, table: string, rows: Row[]): Promise<number> => guard(async () => num(await callRpc<number>(db, 'bk_stage_put', { p_stage: stage, p_table: table, p_rows: rows }))),
    stageSeal: (stage: string, expected: Record<string, number>): Promise<void> => guard(async () => { await callRpc<unknown>(db, 'bk_stage_seal', { p_stage: stage, p_expected: expected }); }),
    preview: (stage: string, mode: RestoreMode): Promise<RestorePreview> => guard(async () => mapPreview((await callRpc<Row>(db, 'bk_preview', { p_stage: stage, p_mode: mode })) as Row)),
    takeSafety: (): Promise<string> => guard(async () => String(await callRpc<string>(db, 'bk_take_safety'))),
    stageFromSafety: (metaId: string): Promise<string> => guard(async () => String(await callRpc<string>(db, 'bk_stage_from_safety', { p_meta: metaId }))),
    apply: (stage: string, mode: RestoreMode, safetyId: string): Promise<RestorePreview> => guard(async () => mapPreview((await callRpc<Row>(db, 'bk_apply', { p_stage: stage, p_mode: mode, p_safety: safetyId })) as Row)),
    discard: (stage: string): Promise<void> => guard(async () => { await callRpc<unknown>(db, 'bk_discard', { p_stage: stage }); }),
  };
}
export type BackupsRepo = ReturnType<typeof createBackupsRepo>;

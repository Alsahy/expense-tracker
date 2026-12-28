import { createHash } from 'node:crypto';
import { DUMP_TABLES, RESTORE_TABLES } from './tables';

export type Row = Record<string, unknown>;
export type BackupKind = 'daily' | 'monthly' | 'manual' | 'pre_restore';

export interface Manifest {
  format: 1;
  app: 'expense-tracker';
  kind: BackupKind;
  taken_at: string;                       // ISO, UTC
  schema_version: string | null;          // latest applied migration, when known
  row_counts: Record<string, number>;     // whole file
  users: string[];
  per_user: Record<string, { row_counts: Record<string, number>; max_seq: number }>;
  /** sha256 of the canonical JSON of `tables`: detects any change/corruption of the DATA, whatever the file formatting */
  tables_sha256: string;
}
export interface BackupFile { manifest: Manifest; tables: Record<string, Row[]> }

export class BackupError extends Error {
  constructor(public code: 'backup_corrupt' | 'backup_unsupported' | 'backup_incomplete', message: string) { super(message); this.name = 'BackupError'; }
}

/** JSON with sorted object keys: the same data always gives the same bytes */
export function canonicalize(v: unknown): string {
  const sort = (x: unknown): unknown => Array.isArray(x) ? x.map(sort)
    : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, sort((x as Record<string, unknown>)[k])])) : x;
  return JSON.stringify(sort(v));
}
export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
export const tablesChecksum = (tables: Record<string, Row[]>): string => sha256(canonicalize(tables));

const countRows = (tables: Record<string, Row[]>) => Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));

export function buildBackup(input: { tables: Record<string, Row[]>; kind: BackupKind; takenAt: Date; schemaVersion?: string | null }): BackupFile {
  const tables: Record<string, Row[]> = {};
  for (const t of DUMP_TABLES) tables[t] = input.tables[t] ?? [];
  const users = [...new Set((tables.user_settings ?? []).map((r) => String(r.user_id)))].sort();
  const per_user: Manifest['per_user'] = {};
  for (const u of users) {
    const rc: Record<string, number> = {}; let max = 0;
    for (const t of RESTORE_TABLES) {
      const rows = (tables[t] ?? []).filter((r) => r.user_id === u);
      rc[t] = rows.length;
      for (const r of rows) if (typeof r.seq === 'number' && r.seq > max) max = r.seq;
    }
    per_user[u] = { row_counts: rc, max_seq: max };
  }
  return {
    manifest: { format: 1, app: 'expense-tracker', kind: input.kind, taken_at: input.takenAt.toISOString(), schema_version: input.schemaVersion ?? null,
      row_counts: countRows(tables), users, per_user, tables_sha256: tablesChecksum(tables) },
    tables,
  };
}

/** throws BackupError unless the file is a complete, untampered backup */
export function verifyBackup(raw: unknown): BackupFile {
  const f = raw as Partial<BackupFile> | null;
  if (!f || typeof f !== 'object' || !f.manifest || !f.tables) throw new BackupError('backup_corrupt', 'الملف مش نسخة احتياطية صالحة (مفيش manifest أو tables).');
  if (f.manifest.format !== 1 || f.manifest.app !== 'expense-tracker') throw new BackupError('backup_unsupported', 'صيغة النسخة مش مدعومة.');
  for (const t of RESTORE_TABLES) if (!Array.isArray(f.tables[t])) throw new BackupError('backup_incomplete', `الجدول ${t} ناقص في النسخة.`);
  for (const [t, n] of Object.entries(f.manifest.row_counts)) {
    if ((f.tables[t]?.length ?? 0) !== n) throw new BackupError('backup_corrupt', `عدد صفوف ${t} مش مطابق للـ manifest (الملف اتعدّل أو اتقطع).`);
  }
  if (tablesChecksum(f.tables) !== f.manifest.tables_sha256) throw new BackupError('backup_corrupt', 'الـ checksum مش مطابق: محتوى النسخة اتغيّر أو اتلف. ماتستخدمهاش.');
  return f as BackupFile;
}

const p2 = (n: number) => String(n).padStart(2, '0');
/** backup-2026-11-30_02-00-05Z.json  (date AND time, sorts chronologically) */
export function stamp(d: Date): string {
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}_${p2(d.getUTCHours())}-${p2(d.getUTCMinutes())}-${p2(d.getUTCSeconds())}Z`;
}
export const backupFileName = (d: Date) => `backup-${stamp(d)}.json`;
export const monthlyFileName = (d: Date) => `backup-${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}.json`;
export function parseStamp(name: string): Date | null {
  const m = /^backup-(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})Z\.json$/.exec(name);
  return m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)) : null;
}

export const serialize = (f: BackupFile): string => canonicalize(f);

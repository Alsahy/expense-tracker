import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildBackup, type BackupFile, type BackupKind, type Row } from './format';
import type { DataSource } from './source';
import { DUMP_TABLES } from './tables';

export function latestMigration(dir = join(process.cwd(), 'supabase', 'migrations')): string | null {
  try { return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().at(-1)?.replace(/\.sql$/, '') ?? null; } catch { return null; }
}

/** every table, every row, every user. A table that cannot be read fails the whole dump (never a silently partial backup). */
export async function dumpAll(src: DataSource, o: { kind: BackupKind; now: Date; schemaVersion?: string | null }): Promise<BackupFile> {
  const tables: Record<string, Row[]> = {};
  for (const t of DUMP_TABLES) tables[t] = await src.fetchAll(t);
  return buildBackup({ tables, kind: o.kind, takenAt: o.now, schemaVersion: o.schemaVersion ?? latestMigration() });
}

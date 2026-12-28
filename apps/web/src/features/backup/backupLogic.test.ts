import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BackupFileError, RESTORE_TABLES, buildExportFile, canonicalize, chunk, exportFileName, fmtSize, freshness, rowsFor, serializeBackup, transactionsCsv, verifyBackupText } from './backupLogic';
import type { BackupMeta, ExportPayload } from '@/api/repositories';

const U = 'u1';
const payload = (n = 2): ExportPayload => ({ format: 1, user_id: U, taken_at: '2026-11-30T02:00:05.000Z', max_seq: 9, row_counts: {}, tables: {
  user_settings: [{ user_id: U }], account_types: [], user_currencies: [], accounts: [{ id: 'a1', user_id: U, name: 'كاش', currency_code: 'EGP' }, { id: 'a2', user_id: U, name: 'محفظة', currency_code: 'KWD' }],
  categories: [{ id: 'c1', user_id: U, name: 'أكل' }], exchange_rates: [], category_budgets: [],
  transactions: Array.from({ length: n }, (_, i) => ({ id: `t${i}`, user_id: U, kind: i ? 'expense' : 'transfer', amount_minor: 12345 + i, currency_code: 'EGP', account_id: 'a1', to_account_id: i ? null : 'a2', to_amount_minor: i ? null : 1500, fee_minor: i ? 0 : 500,
    category_id: i ? 'c1' : null, occurred_on: `2026-11-0${i + 1}`, note: i ? 'فطار, "سريع"' : null, deleted_at: null })) } });
const meta = (o: Partial<BackupMeta>): BackupMeta => ({ id: 'x', kind: 'daily', status: 'success', takenAt: '2026-11-30T00:00:00Z', finishedAt: null, sizeBytes: null, checksum: null, rowCounts: {}, error: null, path: null, ...o });

describe('backup file (same format as the job)', () => {
  it('builds, serialises, and verifies after a round trip', async () => {
    const f = await buildExportFile(payload());
    expect(f.manifest.users).toEqual([U]); expect(f.manifest.row_counts.transactions).toBe(2); expect(f.manifest.per_user[U]!.max_seq).toBe(9);
    expect(Object.keys(f.tables)).toEqual([...RESTORE_TABLES]);
    expect((await verifyBackupText(serializeBackup(f))).manifest.tables_sha256).toBe(f.manifest.tables_sha256);
  });
  it('rejects tampering, truncation, missing tables and foreign files — each with an Arabic message', async () => {
    const text = serializeBackup(await buildExportFile(payload()));
    await expect(verifyBackupText(text.replace('12345', '12346'))).rejects.toThrow(/checksum/);
    await expect(verifyBackupText(text.slice(0, 200))).rejects.toThrow(BackupFileError);
    const j = JSON.parse(text); delete j.tables.accounts; await expect(verifyBackupText(JSON.stringify(j))).rejects.toThrow(/ناقص/);
    const k = JSON.parse(text); k.tables.transactions.pop(); await expect(verifyBackupText(JSON.stringify(k))).rejects.toThrow(/عدد الصفوف/);
    await expect(verifyBackupText('{"hello":1}')).rejects.toThrow(/مش نسخة/);
    await expect(verifyBackupText(JSON.stringify({ manifest: { format: 9 }, tables: {} }))).rejects.toThrow(/مدعومة/);
  });
  it('the web canonicalisation is byte-identical to the job\'s (cross-compatible checksums)', async () => {
    const { canonicalize: node } = await import('../../../../../scripts/backup/format');
    const v = { b: [{ z: 1, a: null }], a: 'فطار', c: { y: 2, x: [3, { q: 1, p: 2 }] } };
    expect(canonicalize(v)).toBe(node(v));
  });
  it('a file written by the JOB code verifies here, and one written here verifies in the job code', async () => {
    const job = await import('../../../../../scripts/backup/format');
    const jobFile = job.buildBackup({ tables: { user_settings: [{ user_id: U, seq: 1 }], transactions: [{ id: 't', user_id: U, seq: 2 }] }, kind: 'daily', takenAt: new Date('2026-11-30T02:00:00Z') });
    expect((await verifyBackupText(JSON.stringify(jobFile))).manifest.users).toEqual([U]);
    const webText = serializeBackup(await buildExportFile(payload()));
    expect(() => job.verifyBackup(JSON.parse(webText))).not.toThrow();
  });
  it('rowsFor keeps only the user\'s rows; chunk splits; file name carries date and time', async () => {
    const f = await buildExportFile(payload(5)); f.tables.transactions!.push({ id: 'other', user_id: 'u2' });
    expect(rowsFor(f, U).transactions).toHaveLength(5);
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(exportFileName(new Date('2026-11-30T02:00:05Z'))).toBe('backup-2026-11-30_02-00-05Z.json');
  });
  it('the table list matches the SQL function and the job', () => {
    const sql = readFileSync('supabase/migrations/20261201100000_backup_restore.sql', 'utf8');
    const m = /bk_tables\(\) returns text\[\][\s\S]*?array\[([^\]]+)\]/.exec(sql)![1]!.split(',').map((s) => s.trim().replace(/'/g, ''));
    expect([...RESTORE_TABLES]).toEqual(m);
  });
});

describe('freshness', () => {
  const now = new Date('2026-11-30T12:00:00Z');
  it('none / ok / warn; safety copies and failures do not count', () => {
    expect(freshness([], now).level).toBe('none');
    expect(freshness([meta({ kind: 'pre_restore', takenAt: '2026-11-30T11:30:00Z' }), meta({ status: 'failed', takenAt: '2026-11-30T11:00:00Z' })], now).level).toBe('none');
    expect(freshness([meta({ takenAt: '2026-11-30T11:30:00Z' })], now)).toMatchObject({ level: 'ok', text: expect.stringContaining('ساعة') });
    expect(freshness([meta({ takenAt: '2026-11-28T20:00:00Z' })], now).level).toBe('warn');   // 40h old
    expect(freshness([meta({ takenAt: '2026-11-25T00:00:00Z' })], now).text).toMatch(/5 يوم/);
  });
  it('fmtSize', () => { expect([fmtSize(null), fmtSize(10), fmtSize(2048), fmtSize(3 * 1024 * 1024)]).toEqual(['', '10 B', '2.0 KB', '3.0 MB']); });
});

describe('transactions CSV', () => {
  it('has a BOM, readable names, per-currency decimals, quoted notes, newest first', () => {
    const csv = transactionsCsv(payload(), (c) => (c === 'KWD' ? 3 : 2)); const lines = csv.replace('﻿', '').trim().split('\r\n');
    expect(csv.charCodeAt(0)).toBe(0xfeff); expect(lines[0]).toContain('التاريخ');
    expect(lines[1]).toBe('2026-11-02,مصروف,123.46,EGP,كاش,,أكل,"فطار, ""سريع""",,,,t1');
    expect(lines[2]).toBe('2026-11-01,تحويل,123.45,EGP,كاش,محفظة,,,1.500,5.00,,t0');     // received amount in the destination's currency (KWD, 3 digits)
  });
});

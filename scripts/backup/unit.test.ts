import { mkdtempSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsv, toCsv } from './csv';
import { BackupError, backupFileName, buildBackup, canonicalize, monthlyFileName, parseStamp, serialize, sha256, verifyBackup, type BackupFile } from './format';
import { createGoogle, googleFromEnv } from './google';
import { pickBackupAt, readIndex, writeBackupToDir } from './layout';
import { monthlyExists, planDailyRetention } from './retention';
import { loadBackupFromFile } from './restore';
import { DUMP_TABLES, RESTORE_TABLES } from './tables';

const U = '11111111-1111-1111-1111-111111111111';
function sample(n = 3, takenAt = new Date('2026-11-30T02:00:05Z'), kind: 'daily' | 'manual' = 'daily'): BackupFile {
  const tx = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, user_id: U, seq: i + 1, amount_minor: 1000 * (i + 1), note: i === 1 ? 'فطار, "سريع"\nسطر' : null }));
  return buildBackup({ tables: { user_settings: [{ user_id: U, seq: 1 }], transactions: tx, currencies: [{ code: 'EGP' }] }, kind, takenAt, schemaVersion: '20261201100000_backup_restore' });
}

describe('format + checksum', () => {
  it('builds a manifest with counts, per-user counts and max_seq', () => {
    const b = sample();
    expect(b.manifest.row_counts.transactions).toBe(3);
    expect(b.manifest.per_user[U]!.row_counts.transactions).toBe(3);
    expect(b.manifest.per_user[U]!.max_seq).toBe(3);
    expect(Object.keys(b.tables)).toEqual([...DUMP_TABLES]);
  });
  it('is deterministic and key-order independent', () => {
    expect(serialize(sample())).toBe(serialize(sample()));
    expect(canonicalize({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
  });
  it('verifies an intact file after a JSON round trip', () => { expect(() => verifyBackup(JSON.parse(serialize(sample())))).not.toThrow(); });
  it('rejects a changed value (tampering) even if counts still match', () => {
    const f = JSON.parse(serialize(sample())); f.tables.transactions[0].amount_minor = 1;
    expect(() => verifyBackup(f)).toThrow(/checksum/);
  });
  it('rejects a truncated file (row count differs from manifest)', () => {
    const f = JSON.parse(serialize(sample())); f.tables.transactions.pop();
    expect(() => verifyBackup(f)).toThrow(BackupError);
  });
  it('rejects a missing table, a foreign file, and garbage', () => {
    const f = JSON.parse(serialize(sample())); delete f.tables.accounts;
    expect(() => verifyBackup(f)).toThrow(/ناقص/);
    expect(() => verifyBackup({ manifest: { format: 2 }, tables: {} })).toThrow(/مدعومة/);
    expect(() => verifyBackup(null)).toThrow(BackupError);
  });
  it('file names carry date AND time and parse back', () => {
    const d = new Date('2026-11-30T02:00:05Z');
    expect(backupFileName(d)).toBe('backup-2026-11-30_02-00-05Z.json');
    expect(parseStamp(backupFileName(d))!.toISOString()).toBe(d.toISOString());
    expect(monthlyFileName(d)).toBe('backup-2026-11.json');
    expect(parseStamp('backup-2026-11.json')).toBeNull();
  });
});

describe('csv', () => {
  it('starts with a BOM and round-trips commas, quotes, newlines and Arabic', () => {
    const rows = [{ id: 'a', note: 'فطار, "سريع"\nسطر', n: 5, j: { x: 1 } }, { id: 'b', note: null, n: 0, j: null }];
    const csv = toCsv(rows); expect(csv.charCodeAt(0)).toBe(0xfeff);
    const p = parseCsv(csv); expect(p[0]).toEqual(['id', 'note', 'n', 'j']);
    expect(p[1]).toEqual(['a', 'فطار, "سريع"\nسطر', '5', '{"x":1}']); expect(p[2]).toEqual(['b', '', '0', '']);
  });
});

describe('retention', () => {
  const day = (i: number) => backupFileName(new Date(Date.UTC(2026, 0, 1 + i, 2)));
  it('keeps the newest 30 and ignores other names', () => {
    const names = [...Array.from({ length: 35 }, (_, i) => day(i)), 'index.json', 'backup-2026-01.json'];
    const p = planDailyRetention(names, 30);
    expect(p.keep).toHaveLength(30); expect(p.remove).toEqual([day(0), day(1), day(2), day(3), day(4)].reverse());
    expect(p.keep[0]).toBe(day(34));
    expect(p.remove).not.toContain('backup-2026-01.json');
  });
  it('detects an existing monthly copy', () => {
    expect(monthlyExists(['backup-2026-11.json'], new Date('2026-11-30'))).toBe(true);
    expect(monthlyExists(['backup-2026-10.json'], new Date('2026-11-30'))).toBe(false);
  });
});

describe('repository layout (35 days)', () => {
  it('keeps 30 dailies, a permanent monthly per month, csv, sidecars and an index', () => {
    const root = mkdtempSync(join(tmpdir(), 'bk-'));
    for (let i = 0; i < 70; i++) { const d = new Date(Date.UTC(2026, 9, 1 + i, 2, 0, 5)); writeBackupToDir(root, sample(2 + (i % 3), d), d); }
    const daily = readdirSync(join(root, 'daily')).filter((f) => f.endsWith('.json'));
    expect(daily).toHaveLength(30);
    expect(readdirSync(join(root, 'daily')).filter((f) => f.endsWith('.sha256'))).toHaveLength(30);
    expect(readdirSync(join(root, 'daily', 'csv'))).toHaveLength(30);                 // csv folders pruned with their json
    expect(readdirSync(join(root, 'monthly')).filter((f) => f.endsWith('.json'))).toEqual(['backup-2026-10.json', 'backup-2026-11.json', 'backup-2026-12.json']);
    expect(existsSync(join(root, 'daily', 'csv', daily[0]!.replace('.json', ''), 'transactions.csv'))).toBe(true);
    const idx = readIndex(root); expect(idx).toHaveLength(33);
    expect(sha256(readFileSync(join(root, 'daily', daily[0]!), 'utf8'))).toBe(readFileSync(join(root, 'daily', `${daily[0]}.sha256`), 'utf8').split(' ')[0]);
    // monthly copy = FIRST backup of that month and survives even though its daily is gone
    expect(JSON.parse(readFileSync(join(root, 'monthly', 'backup-2026-10.json'), 'utf8')).manifest.taken_at).toBe('2026-10-01T02:00:05.000Z');
    // point in time
    expect(pickBackupAt(idx, new Date('2026-12-05T00:00:00Z'))!.taken_at).toBe('2026-12-04T02:00:05.000Z');
    expect(pickBackupAt(idx, new Date('2020-01-01'))).toBeNull();
  });
  it('manual backups are kept apart (newest 20) and never become the monthly copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'bk-'));
    for (let i = 0; i < 25; i++) { const d = new Date(Date.UTC(2026, 10, 1, 1, i)); writeBackupToDir(root, sample(1, d, 'manual'), d); }
    expect(readdirSync(join(root, 'manual')).filter((f) => f.endsWith('.json'))).toHaveLength(20);
    expect(existsSync(join(root, 'monthly'))).toBe(false);
  });
  it('loadBackupFromFile checks the sidecar and the data', () => {
    const root = mkdtempSync(join(tmpdir(), 'bk-')); const d = new Date('2026-11-30T02:00:05Z');
    writeBackupToDir(root, sample(2, d), d); const f = join(root, 'daily', backupFileName(d));
    expect(loadBackupFromFile(f).manifest.row_counts.transactions).toBe(2);
    writeFileSync(f, readFileSync(f, 'utf8').replace('"amount_minor":1000', '"amount_minor":1001'));
    expect(() => loadBackupFromFile(f)).toThrow(/sha256/);
    writeFileSync(f, '{"manifest":'); expect(() => loadBackupFromFile(f)).toThrow();   // truncated
  });
});

describe('google (mocked)', () => {
  function mock(script: (url: string, init: RequestInit) => Response | undefined) {
    const calls: { url: string; init: RequestInit }[] = [];
    const impl = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      if (url.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
      return script(url, init) ?? new Response('{}');
    }) as unknown as typeof fetch;
    return { calls, g: createGoogle({ clientId: 'c', clientSecret: 's', refreshToken: 'r', folderId: 'F', fetchImpl: impl, sleep: async () => undefined }) };
  }
  it('uploads a json file into the folder', async () => {
    const { g, calls } = mock((u) => (u.includes('/upload/drive') ? new Response('{"id":"f1"}') : undefined));
    expect((await g.uploadFile('backup-x.json', '{"a":1}')).id).toBe('f1');
    const up = calls.find((c) => c.url.includes('/upload/drive'))!; expect(String(up.init.body)).toContain('"parents":["F"]'); expect((up.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });
  it('retries 429/5xx then succeeds; gives up on 403', async () => {
    let n = 0; const a = mock((u) => (u.includes('/upload/drive') ? (++n < 3 ? new Response('slow', { status: 429 }) : new Response('{"id":"ok"}')) : undefined));
    expect((await a.g.uploadFile('x', '{}')).id).toBe('ok'); expect(n).toBe(3);
    const b = mock((u) => (u.includes('/upload/drive') ? new Response('nope', { status: 403 }) : undefined));
    await expect(b.g.uploadFile('x', '{}')).rejects.toThrow(/403/);
  });
  it('creates a sheet with one tab per table and moves it into the folder', async () => {
    const { g, calls } = mock((u, i) => (u.endsWith('/v4/spreadsheets') ? new Response('{"spreadsheetId":"S","spreadsheetUrl":"https://s"}') : u.includes('fields=parents') ? new Response('{"parents":["root"]}') : undefined));
    const r = await g.createSheet('backup-x', { a: [{ id: 1, n: 'x' }], b: [] }); expect(r.id).toBe('S');
    const create = JSON.parse(String(calls.find((c) => c.url.endsWith('/v4/spreadsheets'))!.init.body));
    expect(create.sheets.map((s: { properties: { title: string } }) => s.properties.title)).toEqual(['a', 'b']);
    expect(calls.some((c) => c.url.includes('addParents=F') && c.url.includes('removeParents=root'))).toBe(true);
    expect(calls.filter((c) => c.url.includes('/values/'))).toHaveLength(1);        // the empty table is not written
    expect(calls.filter((c) => c.url.includes('/values/')).every((c) => c.url.includes('valueInputOption=RAW'))).toBe(true);   // RAW: a note like =HYPERLINK(...) is stored as text, never run as a formula
  });
  it('prune deletes only old dailies (file and sheet), never monthly copies', async () => {
    const files = [...Array.from({ length: 33 }, (_, i) => ({ id: `d${i}`, name: backupFileName(new Date(Date.UTC(2026, 0, 1 + i, 2))) })), { id: 'm', name: 'backup-2026-01.json' }, { id: 'sh0', name: 'backup-2026-01-01_02-00-00Z' }];
    const deleted: string[] = [];
    const { g } = mock((u, i) => (i.method === 'DELETE' ? (deleted.push(u.split('/files/')[1]!.split('?')[0]!), new Response('')) : u.includes('/drive/v3/files?q=') ? new Response(JSON.stringify({ files })) : undefined));
    await g.prune(30); expect(deleted.sort()).toEqual(['d0', 'd1', 'd2', 'sh0']);
  });
  it('env config: none = disabled, partial = error', () => {
    expect(googleFromEnv({})).toBeNull();
    expect(() => googleFromEnv({ GOOGLE_CLIENT_ID: 'x' })).toThrow(/ناقصة/);
    expect(googleFromEnv({ GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', GOOGLE_REFRESH_TOKEN: 'c', GOOGLE_DRIVE_FOLDER_ID: 'd' })).not.toBeNull();
  });
});

describe('table lists', () => { it('restore tables are a subset of dump tables', () => { for (const t of RESTORE_TABLES) expect(DUMP_TABLES).toContain(t); }); });

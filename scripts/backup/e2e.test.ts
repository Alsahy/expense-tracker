/**
 * End-to-end: real schema (PGlite) -> create data -> backup job -> damage at random -> dry-run -> restore -> compare balances and rows.
 * This exercises the same code the GitHub Action and the admin CLI run; only the network (Supabase HTTP, git push, Google) is replaced.
 */
import { PGlite } from '@electric-sql/pglite';
import { mkdtempSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { backupFileName, canonicalize, sha256 } from './format';
import { readIndex } from './layout';
import { runBackup } from './run';
import { formatPreview, loadBackupFromFile, pickForDate, previewRestore, restoreUser, undoRestore } from './restore';
import { RESTORE_TABLES } from './tables';
import { pgliteSource } from './testing/pgliteSource';

const sup = join(process.cwd(), 'supabase');
const sql = (p: string) => readFileSync(p, 'utf8');
let db: PGlite; let src: ReturnType<typeof pgliteSource>; let A: string; let B: string; let repo: string;
const noPush = () => undefined;

async function state(user: string, live = true): Promise<string> {
  const out: Record<string, unknown[]> = {};
  for (const t of RESTORE_TABLES) {
    const rows = (await src.select(t, { user_id: user })).filter((r) => !live || !r.deleted_at)
      .map((r) => { const { seq, version, updated_at, ...rest } = r as Record<string, unknown>; void seq; void version; void updated_at; return rest; });
    out[t] = rows.sort((x, y) => String(x.id ?? x.user_id) + String(x.currency_code ?? '') < String(y.id ?? y.user_id) + String(y.currency_code ?? '') ? -1 : 1);
  }
  return sha256(canonicalize(out));
}
async function balances(user: string): Promise<string> {
  await db.exec(`select set_config('request.jwt.claim.sub','${user}',false), set_config('request.jwt.claims','{"sub":"${user}","role":"authenticated"}',false)`);
  const r = await db.query<{ account_id: string; balance_minor: string }>('select account_id, balance_minor from public.account_balances(null, true) order by account_id');
  await db.exec(`select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','{"role":"service_role"}',false)`);
  return r.rows.map((x) => `${x.account_id}=${x.balance_minor}`).join(',');
}
const count = async (user: string, live = true) => (await src.select('transactions', { user_id: user })).filter((r) => !live || !r.deleted_at).length;

/** damage "at random" but reproducible: seeded, so a failure can be replayed */
async function damage(user: string, seed: number) {
  await db.exec(`select setseed(${seed});
    select set_config('request.jwt.claim.sub','${user}',false), set_config('request.jwt.claims','{"sub":"${user}","role":"authenticated"}',false);
    delete from public.transactions where user_id='${user}' and kind in ('income','expense') and group_id is null and deleted_at is null and id in
      (select id from public.transactions where user_id='${user}' and kind in ('income','expense') and group_id is null and deleted_at is null order by random() limit 2);
    update public.transactions set deleted_at = now() where id in
      (select id from public.transactions where user_id='${user}' and kind='expense' and group_id is null and deleted_at is null order by random() limit 1);
    update public.transactions set amount_minor = amount_minor + 1, amount_base_minor = amount_base_minor + 1 where id in
      (select id from public.transactions where user_id='${user}' and kind='expense' and group_id is null and deleted_at is null order by random() limit 1);
    update public.accounts set name = name || ' (غلط)' where id = (select id from public.accounts where user_id='${user}' and deleted_at is null order by random() limit 1);
    select public.create_transaction(jsonb_build_object('kind','expense','account_id',(select id from public.accounts where user_id='${user}' and deleted_at is null and currency_code='EGP' order by name limit 1),'amount_minor',424242,'occurred_on',current_date,'note','بعد النسخة'));
    select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','{"role":"service_role"}',false);`);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(sql(join(sup, 'tests/stub/supabase_stub.sql')));
  for (const f of readdirSync(join(sup, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) await db.exec(sql(join(sup, 'migrations', f)));
  await db.exec(sql(join(sup, 'tests/00_helpers.sql')));
  await db.exec(sql(join(__dirname, 'testing/scenario.sql')));
  const ids = await db.query<{ k: string; v: string }>('select k, v from tap.ids'); A = ids.rows.find((r) => r.k === 'a')!.v; B = ids.rows.find((r) => r.k === 'b')!.v;
  src = pgliteSource(db); repo = mkdtempSync(join(tmpdir(), 'bk-e2e-'));
}, 120_000);

describe('backup job', () => {
  it('writes json+csv+sha256, records one backups_meta row per user, and the checksum matches the file', async () => {
    const now = new Date('2026-11-29T02:00:05Z'); let pushed = 0;
    const r = await runBackup({ src, repoDir: repo, now, publish: () => { pushed++; } });
    expect(r.destinations.repo).toBe('ok'); expect(pushed).toBe(1);
    const file = join(repo, 'daily', backupFileName(now)); expect(existsSync(file)).toBe(true);
    expect(existsSync(join(repo, 'daily/csv', `backup-2026-11-29_02-00-05Z/transactions.csv`))).toBe(true);
    expect(existsSync(join(repo, 'monthly/backup-2026-11.json'))).toBe(true);
    const metas = await src.select('backups_meta', { kind: 'daily' });
    expect(metas.map((m) => m.user_id).sort()).toEqual([A, B].sort());
    for (const m of metas) { expect(m.status).toBe('success'); expect(m.checksum_sha256).toBe(sha256(readFileSync(file, 'utf8'))); expect(m.path).toBe(`daily/${backupFileName(now)}`); }
    expect((metas.find((m) => m.user_id === A)!.row_counts as Record<string, number>).transactions).toBe(9);
  });
  it('a failing destination fails the job, is logged as failed for the app, and nothing is reported as success', async () => {
    const before = (await src.select('backups_meta', { status: 'success' })).length;
    await expect(runBackup({ src, repoDir: repo, now: new Date('2026-11-29T03:00:00Z'), publish: () => { throw new Error('push rejected'); } })).rejects.toThrow(/push rejected/);
    const failed = await src.select('backups_meta', { status: 'failed' });
    expect(failed.length).toBe(2); expect(String(failed[0]!.error)).toContain('push rejected');
    expect((await src.select('backups_meta', { status: 'success' })).length).toBe(before);
  });
  it('a Google failure also fails the job (so the alert email fires)', async () => {
    const g = { uploadFile: async () => { throw new Error('Google auth failed: invalid_grant'); }, createSheet: async () => ({ id: 's', url: 'u' }), prune: async () => [] };
    await expect(runBackup({ src, repoDir: repo, now: new Date('2026-11-29T03:30:00Z'), publish: noPush, google: g })).rejects.toThrow(/invalid_grant/);
  });
  it('Google gets: the json, the sheet and the prune; ids are stored in backups_meta.storage', async () => {
    const calls: string[] = [];
    const g = { uploadFile: async (n: string) => { calls.push(`up:${n}`); return { id: 'f1' }; }, createSheet: async (n: string, t: Record<string, unknown[]>) => { calls.push(`sheet:${n}:${Object.keys(t).length}`); return { id: 's1', url: 'u' }; }, prune: async () => { calls.push('prune'); return []; } };
    await runBackup({ src, repoDir: repo, now: new Date('2026-11-29T04:00:00Z'), publish: noPush, google: g });
    expect(calls).toEqual(['up:backup-2026-11-29_04-00-00Z.json', 'sheet:backup-2026-11-29_04-00-00Z:11', 'prune']);
    const m = (await src.select('backups_meta', { kind: 'daily', status: 'success' })).find((x) => (x.storage as Record<string, unknown>).drive_file_id === 'f1');
    expect((m!.storage as Record<string, unknown>).sheet_id).toBe('s1');
  });
  it('"Backup الآن": the hourly watcher does nothing without a request, and fulfils a request', async () => {
    expect((await runBackup({ src, repoDir: repo, now: new Date('2026-11-29T05:00:00Z'), publish: noPush, onlyIfRequested: true, kind: 'manual' })).skipped).toBe(true);
    await src.insert('backups_meta', { user_id: A, kind: 'manual', status: 'requested' });
    const r = await runBackup({ src, repoDir: repo, now: new Date('2026-11-29T05:05:00Z'), publish: noPush, onlyIfRequested: true, kind: 'manual' });
    expect(r.skipped).toBe(false); expect(r.file).toMatch(/^manual\//);
    expect((await src.select('backups_meta', { status: 'requested' })).length).toBe(0);
    expect((await src.select('backups_meta', { user_id: A, kind: 'manual', status: 'success' })).length).toBe(1);
  });
});

describe('restore: the full scenario', () => {
  const original: Record<string, string> = {}; let backupFile = ''; let safetyId = ''; let damaged = '';
  it('1) snapshot the truth, 2) damage randomly', async () => {
    backupFile = join(repo, 'daily', backupFileName(new Date('2026-11-29T02:00:05Z')));
    original.a = await state(A); original.softDeleted = JSON.stringify((await src.select('transactions', { user_id: A })).filter((r) => r.deleted_at).map((r) => r.id).sort()); original.b = await state(B); original.balA = await balances(A); original.balB = await balances(B);
    original.txA = String(await count(A));
    await damage(A, 0.37);
    expect(await state(A)).not.toBe(original.a); expect(await balances(A)).not.toBe(original.balA);
    damaged = await state(A); expect(await count(A)).not.toBe(Number(original.txA));
  });
  it('a newer backup of the DAMAGED state exists, point-in-time still picks the right one', async () => {
    await runBackup({ src, repoDir: repo, now: new Date('2026-11-30T02:00:05Z'), publish: noPush });
    const idx = readIndex(repo);
    expect(pickForDate(repo, new Date('2026-11-29T23:00:00Z'))!.taken_at).toBe('2026-11-29T05:05:00.000Z');   // the manual one of that evening (state not yet damaged)
    expect(pickForDate(repo, new Date('2026-11-29T02:30:00Z'))!.taken_at).toBe('2026-11-29T02:00:05.000Z');
    expect(idx[0]!.taken_at).toBe('2026-11-30T02:00:05.000Z');
  });
  it('3) dry-run: shows the diff and changes NOTHING', async () => {
    const b = loadBackupFromFile(backupFile);
    const p = await previewRestore(src, b, A);
    expect(p.dry_run).toBe(true);
    expect(p.tables.transactions!.add).toBeGreaterThanOrEqual(2);       // 2 hard-deleted
    expect(p.tables.transactions!.revive).toBe(1);                      // 1 soft-deleted
    expect(p.tables.transactions!.remove).toBe(1);                      // the one created after the backup
    expect(p.tables.transactions!.change).toBeGreaterThanOrEqual(1);    // the edited amount
    expect(p.tables.accounts!.change).toBe(1);                          // the renamed account
    expect(formatPreview(p)).toContain('المعاملات');
    expect(await state(A)).toBe(damaged); expect(await state(B)).toBe(original.b);
    expect((await src.select('restore_stages', { user_id: A, status: 'ready' })).length).toBe(0);   // staging cleaned up
  });
  it('a tampered file is refused before anything reaches the database', async () => {
    const bad = join(repo, 'tampered.json'); writeFileSync(bad, readFileSync(backupFile, 'utf8').replace('"amount_minor":30000', '"amount_minor":30001'));
    expect(() => loadBackupFromFile(bad)).toThrow(/checksum|مش مطابق/);
    expect(await state(A)).toBe(damaged);
  });
  it('4) restore (replace): rows AND balances equal the backup; B untouched; safety copy exists', async () => {
    const safetyDir = mkdtempSync(join(tmpdir(), 'bk-safety-'));
    const r = await restoreUser(src, loadBackupFromFile(backupFile), A, { safetyDir });
    safetyId = r.safety_backup_id!;
    expect(r.safety_file && existsSync(r.safety_file)).toBe(true);
    expect(await state(A)).toBe(original.a);                 // live rows identical
    // history: whatever was already deleted at backup time is still deleted; rows made after the backup are soft-deleted, never hard-deleted
    const all = await src.select('transactions', { user_id: A });
    expect(JSON.stringify(all.filter((r) => r.deleted_at && r.note !== 'بعد النسخة').map((r) => r.id).sort())).toBe(original.softDeleted);
    expect(all.filter((r) => r.note === 'بعد النسخة').every((r) => r.deleted_at)).toBe(true);
    expect(await balances(A)).toBe(original.balA);           // balances identical
    expect(await state(B)).toBe(original.b); expect(await balances(B)).toBe(original.balB);
    const meta = (await src.select('backups_meta', { id: safetyId }))[0]!; expect(meta.kind).toBe('pre_restore'); expect(meta.checksum_sha256).toMatch(/^[0-9a-f]{64}$/);
    // the safety file holds the DAMAGED data that the restore replaced
    expect(JSON.parse(readFileSync(r.safety_file!, 'utf8')).row_counts.transactions).toBeGreaterThan(0);
  });
  it('restoring the same backup again is a no-op (idempotent)', async () => {
    const p = await previewRestore(src, loadBackupFromFile(backupFile), A);
    for (const t of RESTORE_TABLES) { const d = p.tables[t]!; expect([d.add, d.revive, d.change, d.remove]).toEqual([0, 0, 0, 0]); }
  });
  it('5) undo brings the damaged state back (nothing is ever lost)', async () => {
    await undoRestore(src, A, safetyId);
    expect(await state(A)).toBe(damaged);
    await restoreUser(src, loadBackupFromFile(backupFile), A);          // go back to the good state for the next test
    expect(await state(A)).toBe(original.a);
  });
  it('merge mode keeps what was added after the backup and only re-adds what is missing', async () => {
    await damage(A, 0.11); const n = await count(A);
    const r = await restoreUser(src, loadBackupFromFile(backupFile), A, { mode: 'merge' });
    expect(r.tables.transactions!.remove).toBe(0);
    expect(await count(A)).toBeGreaterThan(n - 1);                       // nothing deleted
    expect((await src.select('transactions', { user_id: A, note: 'بعد النسخة' })).filter((x) => !x.deleted_at).length).toBeGreaterThanOrEqual(1);
  });
  it('the database refuses apply without a fresh safety backup (even for the service role)', async () => {
    const stage = await src.rpc<string>('bk_stage_create', { p_source: {}, p_user: A });
    for (const t of RESTORE_TABLES) await src.rpc('bk_stage_put', { p_stage: stage, p_table: t, p_rows: loadBackupFromFile(backupFile).tables[t]!.filter((r) => r.user_id === A), p_user: A });
    await src.rpc('bk_stage_seal', { p_stage: stage, p_expected: {}, p_user: A });
    await expect(src.rpc('bk_apply', { p_stage: stage, p_mode: 'replace', p_safety: safetyId, p_user: A })).rejects.toThrow(/safety_backup_required/);
  });
});

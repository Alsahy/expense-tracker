import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs without types
import { evaluateHealth } from './health.mjs';

const now = new Date('2026-12-01T06:00:00Z');
const MB = 1048576;
const stats = (o: Record<string, unknown> = {}) => ({ db_size_bytes: 40 * MB, users: 2, transactions_live: 1200, audit_rows: 5000, tables: [{ table: 'audit_log', bytes: 20 * MB }], last_success_backup: '2026-12-01T00:05:00Z', failed_backups_30d: 0, stuck_requests: 0, ...o });
const run = (o?: Record<string, unknown>) => evaluateHealth(stats(o), now) as { level: string; findings: { level: string; text: string }[]; summary: Record<string, unknown> };

describe('ops health evaluation', () => {
  it('a healthy system is ok and summarised', () => { const r = run(); expect(r.level).toBe('ok'); expect(r.summary).toMatchObject({ db_mb: 40, db_percent: 8, last_backup_hours: 6 }); });
  it('DB size: warn at 70%, fail at 90% of the 500MB free tier', () => {
    expect(run({ db_size_bytes: 360 * MB }).level).toBe('warn');
    expect(run({ db_size_bytes: 460 * MB }).level).toBe('fail');
    expect(run({ db_size_bytes: 340 * MB }).level).toBe('ok');
  });
  it('backup freshness: warn after 30h, fail after 50h, fail when there never was one', () => {
    expect(run({ last_success_backup: '2026-11-29T23:00:00Z' }).level).toBe('warn');       // 31h
    expect(run({ last_success_backup: '2026-11-29T00:00:00Z' }).level).toBe('fail');       // 54h
    expect(run({ last_success_backup: null }).level).toBe('fail');
  });
  it('an empty system (no transactions yet) is not blocked by a missing backup', () => { expect(run({ last_success_backup: null, transactions_live: 0 }).level).toBe('warn'); });
  it('failed backups and stuck requests are warnings', () => {
    const r = run({ failed_backups_30d: 2, stuck_requests: 1 });
    expect(r.level).toBe('warn'); expect(r.findings).toHaveLength(2);
  });
  it('a custom limit is honoured (paid plan)', () => { expect(evaluateHealth(stats({ db_size_bytes: 460 * MB }), now, { dbLimitBytes: 8192 * MB }).level).toBe('ok'); });
});

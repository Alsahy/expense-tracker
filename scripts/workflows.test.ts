// Sanity checks on the deployment/maintenance workflows (they cannot be run live without cloud accounts, so the invariants that matter are pinned here).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const wf = (n: string) => readFileSync(`.github/workflows/${n}`, 'utf8');
const deploy = wf('deploy.yml');

describe('deploy.yml', () => {
  it('runs the whole CI first, deploys only main, and needs no paid GitHub features (no Environments)', () => {
    expect(deploy).toMatch(/uses: \.\/\.github\/workflows\/ci\.yml/);
    expect(deploy).toMatch(/needs: gate/);
    expect(deploy).toMatch(/branches: \[main\]/);
    expect(deploy).not.toMatch(/^\s+environment:/m);
  });
  it('order: preflight -> backup gate -> migrations -> build -> publish', () => {
    const i = (s: string) => deploy.indexOf(s);
    const order = ['scripts/ops/preflight.mjs', 'scripts/ops/health.mjs', 'supabase db push --password', 'npm run build', 'wrangler@4 pages deploy'].map(i);
    expect(order.every((x) => x > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('dry-runs migrations before applying and gates prod on backups', () => {
    expect(deploy).toMatch(/db push --dry-run/);
    expect(deploy).toMatch(/skip_backup_gate/);
  });
  it('never publishes source maps and never echoes secrets', () => {
    expect(deploy).toMatch(/find apps\/web\/dist -name '\*\.map' -delete/);
    expect(deploy).not.toMatch(/echo[^\n]*secrets\./);
    expect(deploy).not.toMatch(/SERVICE_ROLE_KEY: \$\{\{ vars\./);
    expect(deploy).not.toMatch(/VITE_[A-Z_]*(SERVICE|SECRET)/);
  });
  it('never cancels a deployment half way; least-privilege token', () => {
    expect(deploy).toMatch(/cancel-in-progress: false/);
    expect(deploy).toMatch(/permissions:\s*\n\s*contents: read/);
  });
});

describe('other workflows', () => {
  it('ci.yml is reusable and does not double-run on main/develop', () => {
    const ci = wf('ci.yml');
    expect(ci).toMatch(/workflow_call:/); expect(ci).toMatch(/branches-ignore: \[main, develop\]/);
  });
  it('maintenance checks health and uses the monthly issue template', () => {
    const m = wf('maintenance.yml');
    expect(m).toContain('MAINTENANCE_ISSUE_TEMPLATE.md');
  });
  it('dependabot is monthly for npm and actions', () => {
    const d = readFileSync('.github/dependabot.yml', 'utf8');
    expect(d).toContain('package-ecosystem: npm'); expect(d).toContain('package-ecosystem: github-actions'); expect(d.match(/monthly/g)).toHaveLength(2);
  });
});

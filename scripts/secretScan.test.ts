import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper
import { scanDir, scanText } from './lib/secretScan.mjs';

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (role: string) => `${b64({ alg: 'HS256' })}.${b64({ role })}.signature123`;

describe('secret scanner', () => {
  it('flags service_role JWTs, sb_secret_ keys and VITE_ secret variables; allows anon keys', () => {
    expect(scanText(`const k="${jwt('service_role')}"`)).toEqual([{ file: '(text)', line: 1, kind: 'service_role JWT' }]);
    expect(scanText('x = "sb_secret_abcdefghij"')[0]!.kind).toBe('sb_secret key');
    expect(scanText('VITE_SUPABASE_SERVICE_ROLE_KEY=abc')[0]!.kind).toBe('VITE_ secret variable');
    expect(scanText(`const k="${jwt('anon')}"`)).toEqual([]);
    expect(scanText('const url = "https://x.supabase.co"')).toEqual([]);
  });

  it('scans a directory tree, reports the line, skips .env.example and node_modules', () => {
    const d = mkdtempSync(join(tmpdir(), 'scan-'));
    mkdirSync(join(d, 'assets')); mkdirSync(join(d, 'node_modules'));
    writeFileSync(join(d, 'assets', 'index.js'), `a\nb\nvar k="${jwt('service_role')}";`);
    writeFileSync(join(d, 'node_modules', 'x.js'), `"${jwt('service_role')}"`);
    writeFileSync(join(d, '.env.example'), 'VITE_SERVICE_KEY=placeholder');
    writeFileSync(join(d, 'fixture.test.ts'), `"sb_secret_abcdefghij"`);   // fake secrets in tests are ignored
    writeFileSync(join(d, 'fixture.test.ts'), '"sb_secret_abcdefghij"');   // fake secrets inside tests are ignored
    const f = scanDir(d);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ line: 3, kind: 'service_role JWT' });
  });

  it('the CLI exits 1 on a leak and 0 when clean', () => {
    const d = mkdtempSync(join(tmpdir(), 'cli-'));
    mkdirSync(join(d, 'apps/web/dist'), { recursive: true });
    const script = join(process.cwd(), 'scripts/check-no-secrets.mjs');
    writeFileSync(join(d, 'apps/web/dist/a.js'), 'console.log(1)');
    expect(spawnSync('node', [script], { cwd: d }).status).toBe(0);
    writeFileSync(join(d, 'apps/web/dist/a.js'), `var k="${jwt('service_role')}"`);
    const r = spawnSync('node', [script], { cwd: d, encoding: 'utf8' });
    expect(r.status).toBe(1); expect(r.stderr).toMatch(/SECRET LEAK/);
  });
});

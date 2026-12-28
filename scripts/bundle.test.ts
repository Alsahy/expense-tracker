// The BUILT bundle (apps/web/dist) must not contain secrets, server-only names or source maps. Runs whenever a build exists (CI builds first).
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { scanDir } from './lib/secretScan.mjs';

const dist = join(process.cwd(), 'apps/web/dist');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

describe.skipIf(!existsSync(dist))('built bundle', () => {
  const files = existsSync(dist) ? walk(dist) : [];
  const text = files.filter((f) => /\.(js|html|css|webmanifest|json)$/.test(f)).map((f) => [f, readFileSync(f, 'utf8')] as const);
  it('the secret scanner finds nothing', () => { expect(scanDir(dist)).toEqual([]); });
  it('no server-only names, tokens or private keys', () => {
    const bad = [/SUPABASE_SERVICE_ROLE/i, /service_role/, /sb_secret_[A-Za-z0-9_-]{20,}/, /BACKUP_REPO_TOKEN/, /GOOGLE_CLIENT_SECRET/, /GOOGLE_REFRESH_TOKEN/, /\bghp_[A-Za-z0-9]{20,}/, /\bgithub_pat_/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bAIza[0-9A-Za-z_-]{30,}/, /\bxox[bp]-/];
    for (const [f, t] of text) for (const re of bad) {
      // the browser client legitimately REFUSES service keys, so the word may appear in its guard code: only a key-shaped value is a leak
      if (re.source === 'service_role') { expect(t, f).not.toMatch(/eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/); continue; }
      expect(t, `${re} in ${f}`).not.toMatch(re);
    }
  });
  it('every JWT-looking string in the bundle is NOT a service_role token', () => {
    for (const [f, t] of text) for (const m of t.match(/eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g) ?? []) {
      const payload = JSON.parse(Buffer.from(m.split('.')[1]!, 'base64url').toString('utf8')) as { role?: string };
      expect(payload.role, `${f}: ${m.slice(0, 20)}…`).not.toBe('service_role');
    }
  });
  it('no source maps are published', () => {
    expect(files.filter((f) => f.endsWith('.map'))).toEqual([]);
    for (const [f, t] of text) expect(t, f).not.toMatch(/sourceMappingURL=/);
  });
  it('the .env files are not part of the build output', () => { expect(files.filter((f) => /(^|\/)\.env/.test(f))).toEqual([]); });
});

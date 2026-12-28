import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;
// test files hold fake secrets on purpose and are never bundled (dist is scanned in full)
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const SKIP_DIRS = new Set(['node_modules', '.git']);
const TEXT_EXT = /\.(js|mjs|cjs|ts|tsx|jsx|html|css|json|map|env|txt|md|yml|yaml)$/i;

function jwtRole(token) {
  try {
    const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8')).role;
  } catch { return undefined; }
}

/** returns [{file, line, kind}] for every secret-looking thing in one text */
export function scanText(text, file = '(text)') {
  const out = [];
  text.split('\n').forEach((lineText, i) => {
    const line = i + 1;
    if (/sb_secret_[A-Za-z0-9_-]{8,}/.test(lineText)) out.push({ file, line, kind: 'sb_secret key' });
    for (const m of lineText.match(JWT_RE) ?? []) {
      if (jwtRole(m) === 'service_role') out.push({ file, line, kind: 'service_role JWT' });
    }
    if (/VITE_[A-Z0-9_]*(SERVICE|SECRET)[A-Z0-9_]*\s*[=:]\s*\S+/.test(lineText)) out.push({ file, line, kind: 'VITE_ secret variable' });
  });
  return out;
}

export function scanDir(dir, { skipFiles = [] } = {}) {
  const findings = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (SKIP_DIRS.has(name)) continue;
      const p = join(d, name);
      const s = statSync(p);
      if (s.isDirectory()) walk(p);
      else if ((TEXT_EXT.test(name) || name.startsWith('.env')) && !name.endsWith('.example') && !skipFiles.includes(p) && !TEST_FILE.test(name) && s.size < 20_000_000) {
        findings.push(...scanText(readFileSync(p, 'utf8'), p));
      }
    }
  };
  walk(dir);
  return findings;
}

// Fails (exit 1) if any secret reaches the frontend sources or the built bundle.
import { existsSync } from 'node:fs';
import { scanDir } from './lib/secretScan.mjs';

const targets = ['apps/web/src', 'apps/web/dist', 'apps/web/index.html', 'apps/web/public'].filter(existsSync);
let bad = [];
for (const t of targets) {
  if (t.endsWith('.html')) { const { scanText } = await import('./lib/secretScan.mjs'); const { readFileSync } = await import('node:fs'); bad.push(...scanText(readFileSync(t, 'utf8'), t)); }
  else bad.push(...scanDir(t));
}
for (const f of existsSync('apps/web') ? ['apps/web/.env', 'apps/web/.env.local', '.env', '.env.local'].filter(existsSync) : []) {
  const { scanText } = await import('./lib/secretScan.mjs'); const { readFileSync } = await import('node:fs');
  bad.push(...scanText(readFileSync(f, 'utf8'), f));
}
if (bad.length) {
  console.error('SECRET LEAK:'); for (const b of bad) console.error(` - ${b.file}:${b.line} ${b.kind}`);
  process.exit(1);
}
console.log(`ok: no secrets in ${targets.length ? targets.join(', ') : '(nothing to scan yet)'}`);

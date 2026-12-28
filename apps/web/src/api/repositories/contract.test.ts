import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RPC_CONTRACT } from './base';

// Parameter names of every public SQL function, read straight from the migrations.
const sql = readdirSync('supabase/migrations').filter((f) => f.endsWith('.sql')).sort()
  .map((f) => readFileSync(join('supabase/migrations', f), 'utf8')).join('\n');

function paramsOf(fn: string): string[][] {
  const out: string[][] = [];
  const re = new RegExp(`create (?:or replace )?function public\\.${fn}\\s*\\(([\\s\\S]*?)\\)\\s*returns`, 'gi');
  for (const m of sql.matchAll(re)) {
    const body = m[1]!.replace(/--.*$/gm, '');
    const parts: string[] = []; let depth = 0, cur = '';
    for (const ch of body) {
      if (ch === '(') depth++; if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
    }
    parts.push(cur);
    out.push(parts.map((p) => p.trim().split(/\s+/)[0]!).filter(Boolean));
  }
  return out;
}

describe('RPC contract (TypeScript <-> SQL)', () => {
  for (const [name, expected] of Object.entries(RPC_CONTRACT)) {
    it(`${name}(${expected.join(', ')})`, () => {
      const defs = paramsOf(name);
      expect(defs.length, `function ${name} not found in migrations`).toBeGreaterThan(0);
      // get_fx_rate_info and the bk_* functions also have a trailing p_user (service role only; the app never sends it)
      const ok = defs.some((d) => d.slice(0, expected.length).join() === expected.join() && d.length - expected.length <= (name === 'get_fx_rate_info' || name.startsWith('bk_') ? 1 : 0));
      expect(ok, `declared: ${JSON.stringify(defs)}`).toBe(true);
    });
  }
});

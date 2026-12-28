// Runs the migrations + SQL tests on an in-process Postgres (PGlite).
//   node supabase/tests/run_tests.mjs [--only 03]
// Needs:  npm i @electric-sql/pglite
// (On a real Supabase project you can instead run the same .sql files with psql.)
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;

const db = new PGlite();
const run = async (label, sql) => {
  try {
    await db.exec(sql);
  } catch (e) {
    console.error(`\n✗ ${label} failed:\n  ${e.message}`);
    if (e.position) {
      const pos = Number(e.position);
      console.error(`  near: ${JSON.stringify(sql.slice(Math.max(0, pos - 80), pos + 80))}`);
    }
    process.exit(2);
  }
};

await run('supabase stub', readFileSync(join(here, 'stub/supabase_stub.sql'), 'utf8'));

for (const f of readdirSync(join(root, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  await run(`migration ${f}`, readFileSync(join(root, 'migrations', f), 'utf8'));
  console.log(`✓ migration ${f}`);
}

await run('helpers', readFileSync(join(here, '00_helpers.sql'), 'utf8'));
await db.exec(`grant usage on schema tap to public; grant all on tap.results to public;
               grant usage, select on sequence tap.results_id_seq to public;`);

const files = readdirSync(here).filter((f) => /^\d\d_.*\.sql$/.test(f) && !f.startsWith('00_')).sort()
  .filter((f) => !only || f.startsWith(only));

for (const f of files) {
  await run(`test file ${f}`, readFileSync(join(here, f), 'utf8'));
}

const { rows } = await db.query('select file, name, ok, detail from tap.results order by id');
let pass = 0, fail = 0;
for (const r of rows) {
  if (r.ok) pass++;
  else { fail++; console.log(`  ✗ [${r.file}] ${r.name}\n      ${r.detail ?? ''}`); }
}
console.log(`\n${pass + fail} checks: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

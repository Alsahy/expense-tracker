// Health check used by the deploy gate (prod) and the monthly maintenance job.
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/ops/health.mjs [--json]
// Reads ONE service_role-only function (ops_db_stats): counts, sizes and timestamps, never user content.
import { pathToFileURL } from 'node:url';

export const FREE_TIER_DB_BYTES = 500 * 1024 * 1024;   // Supabase free plan: 500 MB database
const H = 3600_000;

/** @param {any} stats result of ops_db_stats()  @param {Date} now  @param {{dbLimitBytes?:number}} [o]
 *  @returns {{level:'ok'|'warn'|'fail', findings:{level:'warn'|'fail', text:string}[], summary:Record<string,string|number>}} */
export function evaluateHealth(stats, now, o = {}) {
  const limit = o.dbLimitBytes ?? FREE_TIER_DB_BYTES;
  const findings = [];
  const add = (level, text) => findings.push({ level, text });
  const mb = (b) => Math.round(b / 1048576);

  const used = Number(stats.db_size_bytes), pct = Math.round((used / limit) * 100);
  if (pct >= 90) add('fail', `قاعدة البيانات ${mb(used)}MB = ${pct}% من الحد (${mb(limit)}MB). لازم تتصرف دلوقتي (نظّف audit_log أو ارفع الخطة).`);
  else if (pct >= 70) add('warn', `قاعدة البيانات ${mb(used)}MB = ${pct}% من الحد. خطّط للتنظيف أو الترقية.`);

  const last = stats.last_success_backup ? new Date(stats.last_success_backup) : null;
  const ageH = last ? (now.getTime() - last.getTime()) / H : null;
  const empty = Number(stats.transactions_live) === 0;       // nothing to lose yet: a missing/old backup is a reminder, not a blocker
  if (!last) add(empty ? 'warn' : 'fail', 'مفيش أي نسخة احتياطية ناجحة مسجّلة.');
  else if (ageH > 50) add(empty ? 'warn' : 'fail', `آخر نسخة ناجحة من ${Math.round(ageH)} ساعة (أكتر من يومين). راجع job الـ backup.`);
  else if (ageH > 30) add('warn', `آخر نسخة ناجحة من ${Math.round(ageH)} ساعة (المفروض كل 24).`);
  if (Number(stats.failed_backups_30d) > 0) add('warn', `${stats.failed_backups_30d} محاولة backup فشلت في آخر 30 يوم.`);
  if (Number(stats.stuck_requests) > 0) add('warn', `${stats.stuck_requests} طلب "Backup الآن" معلّق من أكتر من 3 ساعات (الـ watcher واقف؟).`);

  const level = findings.some((f) => f.level === 'fail') ? 'fail' : findings.length ? 'warn' : 'ok';
  const top = Array.isArray(stats.tables) ? stats.tables.slice(0, 3).map((t) => `${t.table}=${mb(t.bytes)}MB`).join(', ') : '';
  return { level, findings, summary: { db_mb: mb(used), db_percent: pct, users: Number(stats.users), transactions: Number(stats.transactions_live), audit_rows: Number(stats.audit_rows), last_backup_hours: ageH === null ? 'never' : Math.round(ageH), biggest_tables: top } };
}

async function main() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) { console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required'); process.exit(2); }
  const r = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/ops_db_stats`, { method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: '{}' });
  if (!r.ok) { console.error(`ops_db_stats failed: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`); process.exit(2); }
  const res = evaluateHealth(await r.json(), new Date());
  if (process.argv.includes('--json')) console.log(JSON.stringify(res, null, 2));
  else {
    console.log(`health: ${res.level.toUpperCase()}`); console.log(JSON.stringify(res.summary));
    for (const f of res.findings) console.log(`${f.level === 'fail' ? '::error::' : '::warning::'}${f.text}`);
  }
  process.exit(res.level === 'fail' ? 1 : 0);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();

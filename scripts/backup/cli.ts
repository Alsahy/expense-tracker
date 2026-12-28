/**
 * Admin CLI (runs on YOUR machine with the service key in env; the key never goes in the repo or the app).
 *   npm run backup:cli -- list    --repo ../expense-backups
 *   npm run backup:cli -- restore --repo ../expense-backups --date 2026-11-28 --user <uuid>            (dry-run, default)
 *   npm run backup:cli -- restore --repo ../expense-backups --date 2026-11-28 --user <uuid> --apply --yes
 *   npm run backup:cli -- restore --file backup-....json --user <uuid> --mode merge --apply --yes
 *   npm run backup:cli -- undo    --user <uuid> --safety <backups_meta id>
 *   npm run backup:cli -- export  --out manual-export.json
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dumpAll } from './dump';
import { serialize } from './format';
import { readIndex } from './layout';
import { formatPreview, loadBackupFromFile, pickForDate, previewRestore, restoreUser, undoRestore, type Mode } from './restore';
import { supabaseSource } from './source';

function parse(argv: string[]) {
  const [cmd, ...rest] = argv; const o: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) { const a = rest[i]!; if (!a.startsWith('--')) continue; const n = rest[i + 1]; if (n && !n.startsWith('--')) { o[a.slice(2)] = n; i++; } else o[a.slice(2)] = true; }
  return { cmd, o };
}
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`المتغير ${k} مش متظبط.`); return v; };
const db = () => supabaseSource(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'));

async function main() {
  const { cmd, o } = parse(process.argv.slice(2));
  const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
  if (cmd === 'list') {
    const rows = readIndex(resolve(str('repo') ?? '.'));
    if (!rows.length) return console.log('مفيش نسخ.');
    for (const e of rows) console.log(`${e.taken_at}  ${e.kind.padEnd(8)} ${e.file}  (${e.users} مستخدم, ${e.row_counts.transactions ?? 0} معاملة)  sha256=${e.sha256.slice(0, 12)}…`);
  } else if (cmd === 'export') {
    const b = await dumpAll(db(), { kind: 'manual', now: new Date() }); const out = str('out') ?? `backup-manual-${Date.now()}.json`;
    writeFileSync(out, serialize(b)); console.log(`✓ اتحفظ ${out}`);
  } else if (cmd === 'restore' || cmd === 'undo') {
    const user = str('user'); if (!user) throw new Error('--user <uuid> مطلوب.');
    if (cmd === 'undo') {
      const safety = str('safety'); if (!safety) throw new Error('--safety <id> مطلوب.');
      if (!(o.apply && o.yes)) throw new Error('الأمر ده بيغيّر البيانات: أضف --apply --yes.');
      console.log(formatPreview(await undoRestore(db(), user, safety))); return;
    }
    let file = str('file');
    if (!file) {
      const repo = resolve(str('repo') ?? '.'); const e = str('date') ? pickForDate(repo, new Date(str('date')!.length <= 10 ? `${str('date')}T23:59:59Z` : str('date')!)) : readIndex(repo).find((x) => x.kind !== 'pre_restore') ?? null;
      if (!e) throw new Error('مفيش نسخة مناسبة للتاريخ ده.');
      file = join(repo, e.file); console.log(`النسخة المختارة: ${e.file} (اتاخدت ${e.taken_at})`);
    }
    const mode = (str('mode') ?? 'replace') as Mode; if (mode !== 'replace' && mode !== 'merge') throw new Error('--mode لازم replace أو merge.');
    const backup = loadBackupFromFile(file); console.log('✓ النسخة سليمة (checksum مطابق).');
    const apply = o.apply === true && o.yes === true;
    if (!apply) { console.log(formatPreview(await previewRestore(db(), backup, user, mode))); console.log('\nده Dry-run: ماتغيّرش حاجة. للتنفيذ أضف --apply --yes'); return; }
    const r = await restoreUser(db(), backup, user, { mode, safetyDir: str('safety-dir') ?? 'safety' });
    console.log(formatPreview(r)); console.log(`\n✓ تم الاسترجاع. نسخة الأمان: id=${r.safety_backup_id}${r.safety_file ? ` + ملف ${r.safety_file}` : ''}\nللتراجع: undo --user ${user} --safety ${r.safety_backup_id} --apply --yes`);
  } else console.log('الأوامر: list | restore | undo | export  (شوف الشرح أعلى الملف)');
}
main().catch((e) => { console.error(`✗ ${e instanceof Error ? e.message : e}`); process.exit(1); });

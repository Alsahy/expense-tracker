-- Operations: one read-only health snapshot for the monthly maintenance job (DB size vs the free-tier limit, row counts, backup freshness).
-- service_role only (the maintenance workflow holds that key as a GitHub secret). Returns NO user content: counts, sizes and timestamps only.
create or replace function public.ops_db_stats() returns jsonb
language sql stable security definer set search_path = public, pg_catalog as $$
  select jsonb_build_object(
    'taken_at',            now(),
    'db_size_bytes',       pg_database_size(current_database()),
    'users',               (select count(*) from auth.users),
    'transactions',        (select count(*) from public.transactions),
    'transactions_live',   (select count(*) from public.transactions where deleted_at is null),
    'audit_rows',          (select count(*) from public.audit_log),
    'tables',              coalesce((select jsonb_agg(jsonb_build_object('table', c.relname, 'bytes', pg_total_relation_size(c.oid)) order by pg_total_relation_size(c.oid) desc)
                                     from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'), '[]'::jsonb),
    'last_success_backup', (select max(finished_at) from public.backups_meta where status = 'success' and kind in ('daily', 'monthly', 'manual')),
    'last_success_daily',  (select max(finished_at) from public.backups_meta where status = 'success' and kind = 'daily'),
    'failed_backups_30d',  (select count(*) from public.backups_meta where status = 'failed' and created_at > now() - interval '30 days'),
    'stuck_requests',      (select count(*) from public.backups_meta where status = 'requested' and created_at < now() - interval '3 hours')
  );
$$;
revoke all on function public.ops_db_stats() from public, anon, authenticated;
grant execute on function public.ops_db_stats() to service_role;

-- Realtime sync, part 2: the earlier migration (20261127100800) publishes transactions/accounts/categories/exchange_rates/user_settings;
-- this adds category_budgets (Phase 7). Row Level Security still decides what each subscriber receives (Realtime applies the subscriber's RLS to every event),
-- so a device only ever gets its owner's rows. Idempotent; a no-op where the publication does not exist (plain Postgres / tests).
create or replace function app_private.ensure_realtime_tables() returns text[]
language plpgsql security definer set search_path = pg_catalog, public as $$
declare t text; added text[] := '{}';
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return added; end if;
  foreach t in array array['transactions', 'accounts', 'categories', 'category_budgets'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
      added := added || t;
    end if;
  end loop;
  return added;
end $$;
revoke all on function app_private.ensure_realtime_tables() from public, anon, authenticated;

select app_private.ensure_realtime_tables();

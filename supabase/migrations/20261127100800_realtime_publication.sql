-- =============================================================================
-- 09 | Realtime: publish the synced tables (ADR-002: Realtime is only a "something
-- changed" signal, the client then runs a delta pull with seq > cursor).
-- Guarded: on a plain Postgres without the Supabase publication this is a no-op.
-- Realtime applies the table RLS policies, so a client only receives its own rows.
-- =============================================================================
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['transactions','accounts','categories','exchange_rates','user_settings'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

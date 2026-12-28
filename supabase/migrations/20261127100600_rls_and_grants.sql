-- =============================================================================
-- 07 | Row Level Security + grants
-- Rule: a signed-in user sees and changes ONLY rows where user_id = auth.uid().
-- (select auth.uid()) is wrapped so Postgres evaluates it once per statement.
-- Transactions are never hard-deleted through the API (soft delete via
-- delete_transaction); audit_log is read-only for users.
-- =============================================================================

alter table public.currencies      enable row level security;
alter table public.user_settings   enable row level security;
alter table public.accounts        enable row level security;
alter table public.categories      enable row level security;
alter table public.exchange_rates  enable row level security;
alter table public.transactions    enable row level security;
alter table public.audit_log       enable row level security;
alter table public.backups_meta    enable row level security;

-- reference data: readable by any signed-in user, writable by nobody (service role only)
create policy currencies_read on public.currencies
  for select to authenticated using (true);

-- select / insert / update on the user-owned tables
do $$
declare t text;
begin
  foreach t in array array['user_settings','accounts','categories','exchange_rates','transactions'] loop
    execute format('create policy %I on public.%I for select to authenticated using (user_id = (select auth.uid()))',
                   t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (user_id = (select auth.uid()))',
                   t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
                   t || '_update', t);
  end loop;
end $$;

-- hard delete only where the data model allows it (FKs still block rows in use)
create policy accounts_delete on public.accounts
  for delete to authenticated using (user_id = (select auth.uid()));
create policy exchange_rates_delete on public.exchange_rates
  for delete to authenticated using (user_id = (select auth.uid()));
create policy categories_delete on public.categories
  for delete to authenticated using (user_id = (select auth.uid()) and not is_system);

-- audit log: read own
create policy audit_log_select on public.audit_log
  for select to authenticated using (user_id = (select auth.uid()));

-- backups: read own; the app may only ask for a manual backup (the job itself runs as service role)
create policy backups_meta_select on public.backups_meta
  for select to authenticated using (user_id = (select auth.uid()));
create policy backups_meta_request on public.backups_meta
  for insert to authenticated
  with check (user_id = (select auth.uid()) and kind = 'manual' and status = 'requested');

-- -----------------------------------------------------------------------------
-- Privileges: start from nothing, then grant exactly what is needed.
-- -----------------------------------------------------------------------------
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon;

grant usage on schema public to authenticated;
grant select                         on public.currencies                               to authenticated;
grant select, insert, update         on public.user_settings, public.transactions       to authenticated;
grant select, insert, update, delete on public.accounts, public.categories,
                                          public.exchange_rates                         to authenticated;
grant select                         on public.audit_log                                to authenticated;
grant select, insert                 on public.backups_meta                             to authenticated;
grant select on public.v_flows, public.v_monthly_expense_by_category,
                public.v_daily_summary, public.v_weekly_summary                          to authenticated;

-- defaults (nextval(sync_seq)) and the touch trigger run with the caller's rights
grant usage on sequence public.sync_seq to authenticated;

grant execute on all functions in schema public to authenticated;

-- future objects created by the migration role do not leak to anon
alter default privileges in schema public revoke all on tables    from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke execute on functions from anon;

-- =============================================================================
-- 11 | Backup / Restore engine (server side)
--
--  * bk_export       : one user's data as JSON (the unit of every backup)
--  * staging         : a backup is first loaded into restore_stages/restore_stage_rows ("temporary tables"),
--                      validated, previewed (dry-run) and only then merged
--  * bk_preview      : dry-run. Runs the REAL merge inside a sub-transaction and rolls it back, so the
--                      counts and the balances-after are exactly what apply would produce
--  * bk_apply        : the merge, one transaction, refused unless a fresh, verified safety backup exists
--  * bk_take_safety  : server-side safety copy (kept in the DB) + its backups_meta record
--
-- Restore never hard-deletes live rows: rows that are not in the backup are SOFT-deleted (deleted_at),
-- so even a wrong restore can be undone from the safety backup. mode 'replace' = state exactly as in the
-- backup (point in time); mode 'merge' = only bring back what is missing / soft-deleted, touch nothing else.
-- During the merge the *business-rule* triggers (guards, tx_prepare, split check) are disabled
-- (ALTER TABLE ... DISABLE TRIGGER is transactional: nobody else ever sees them off) because the backup is
-- already-valid data and tx_prepare would otherwise rewrite fields such as needs_review. touch (version /
-- updated_at / seq), user_id_immutable and the audit trigger stay ON, so devices re-sync the restored rows.
-- =============================================================================

create table public.restore_stages (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  source      jsonb not null default '{}'::jsonb,       -- manifest of the backup being loaded
  expected    jsonb not null default '{}'::jsonb,       -- row counts the sender says it loaded (checked on seal)
  status      text  not null default 'loading' check (status in ('loading','ready','applied','discarded')),
  created_at  timestamptz not null default now(),
  applied_at  timestamptz,
  result      jsonb
);
create table public.restore_stage_rows (
  id          bigint generated always as identity primary key,
  stage_id    uuid not null references public.restore_stages (id) on delete cascade,
  table_name  text not null,
  rows        jsonb not null
);
create index restore_stage_rows_stage_idx on public.restore_stage_rows (stage_id, table_name);

create table public.restore_safety_copies (
  meta_id     uuid primary key references public.backups_meta (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  payload     jsonb not null,
  created_at  timestamptz not null default now()
);

alter table public.restore_stages        enable row level security;
alter table public.restore_stage_rows    enable row level security;
alter table public.restore_safety_copies enable row level security;
revoke all on public.restore_stages, public.restore_stage_rows, public.restore_safety_copies from anon, authenticated;
-- (no policies: only the SECURITY DEFINER functions below touch these tables)

create index if not exists backups_meta_requested_idx on public.backups_meta (created_at) where status = 'requested';

-- -----------------------------------------------------------------------------
-- helpers
-- -----------------------------------------------------------------------------
create or replace function app_private.bk_tables() returns text[] language sql immutable as $$
  -- dependency order (parents first). audit_log / backups_meta / currencies are dumped but never restored.
  select array['user_settings','account_types','user_currencies','accounts','categories','exchange_rates','category_budgets','transactions']
$$;

create or replace function app_private.bk_pk(t text) returns text[] language sql immutable as $$
  select case t when 'user_settings' then array['user_id'] when 'user_currencies' then array['user_id','currency_code'] else array['id'] end
$$;

create or replace function app_private.bk_has_col(t text, c text) returns boolean language sql stable as $$
  select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = c)
$$;

-- who is acting: the caller itself, or (service role only) any user named explicitly
create or replace function app_private.bk_actor(p_user uuid) returns uuid language plpgsql stable as $$
declare v_me uuid := auth.uid(); v_role text;
begin
  v_role := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', current_setting('request.jwt.claim.role', true));
  if v_me is null and v_role is distinct from 'service_role' then
    raise exception 'not_authenticated: sign in first' using errcode = '28000';
  end if;
  if p_user is null then
    if v_me is null then raise exception 'validation: user id required' using errcode = '22023'; end if;
    return v_me;
  end if;
  if v_me is not null and v_me <> p_user and v_role is distinct from 'service_role' then
    raise exception 'forbidden: you can only back up / restore your own data' using errcode = '42501';
  end if;
  return p_user;
end $$;

create or replace function app_private.bk_current_seq(p_user uuid) returns bigint language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t text; v bigint := 0; m bigint;
begin
  foreach t in array app_private.bk_tables() loop
    if app_private.bk_has_col(t, 'seq') then
      execute format('select coalesce(max(seq), 0) from public.%I where user_id = $1', t) into m using p_user;
      v := greatest(v, m);
    end if;
  end loop;
  return v;
end $$;

-- one user's data (every table, soft-deleted rows included), canonical key order = primary key
create or replace function public.bk_export(p_user uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); t text; v_rows jsonb; v_tables jsonb := '{}'; v_counts jsonb := '{}';
begin
  foreach t in array app_private.bk_tables() loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x) order by %s), ''[]'') from public.%I x where x.user_id = $1',
                   (select string_agg(format('x.%I', c), ', ') from unnest(app_private.bk_pk(t)) c), t)
      into v_rows using v_user;
    v_tables := v_tables || jsonb_build_object(t, v_rows);
    v_counts := v_counts || jsonb_build_object(t, jsonb_array_length(v_rows));
  end loop;
  return jsonb_build_object('format', 1, 'user_id', v_user, 'taken_at', now(), 'max_seq', app_private.bk_current_seq(v_user),
                            'row_counts', v_counts, 'tables', v_tables);
end $$;

-- -----------------------------------------------------------------------------
-- staging
-- -----------------------------------------------------------------------------
create or replace function public.bk_stage_create(p_source jsonb default '{}', p_user uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); v_id uuid;
begin
  delete from public.restore_stages where created_at < now() - interval '7 days';                 -- housekeeping
  delete from public.restore_safety_copies where created_at < now() - interval '30 days';
  insert into public.restore_stages (user_id, source) values (v_user, coalesce(p_source, '{}')) returning id into v_id;
  return v_id;
end $$;

create or replace function app_private.bk_stage_get(p_stage uuid, p_user uuid, p_status text[]) returns public.restore_stages
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare s public.restore_stages;
begin
  select * into s from public.restore_stages where id = p_stage and user_id = p_user;
  if not found then raise exception 'stage_not_found: unknown restore stage' using errcode = 'P0002'; end if;
  if not (s.status = any (p_status)) then raise exception 'stage_not_ready: stage is %', s.status using errcode = '55000'; end if;
  return s;
end $$;

create or replace function public.bk_stage_put(p_stage uuid, p_table text, p_rows jsonb, p_user uuid default null) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); v_n integer; v_mine jsonb;
begin
  perform app_private.bk_stage_get(p_stage, v_user, array['loading']);
  if not (p_table = any (app_private.bk_tables())) then raise exception 'validation: table % cannot be restored', p_table using errcode = '22023'; end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'validation: rows must be an array' using errcode = '22023'; end if;
  -- a backup of several users can be loaded: only this user's rows are ever kept
  select coalesce(jsonb_agg(r), '[]') into v_mine from jsonb_array_elements(p_rows) r where (r ->> 'user_id')::uuid = v_user;
  v_n := jsonb_array_length(v_mine);
  if v_n > 0 then insert into public.restore_stage_rows (stage_id, table_name, rows) values (p_stage, p_table, v_mine); end if;
  return v_n;
end $$;

create or replace function public.bk_stage_seal(p_stage uuid, p_expected jsonb default '{}', p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); t text; v_have integer; v_counts jsonb := '{}'; v_want integer;
begin
  perform app_private.bk_stage_get(p_stage, v_user, array['loading']);
  foreach t in array app_private.bk_tables() loop
    select coalesce(sum(jsonb_array_length(rows)), 0) into v_have from public.restore_stage_rows where stage_id = p_stage and table_name = t;
    v_counts := v_counts || jsonb_build_object(t, v_have);
    v_want := (p_expected ->> t)::integer;
    if v_want is not null and v_want <> v_have then
      raise exception 'stage_incomplete: table % has % rows, expected %', t, v_have, v_want using errcode = '22023';
    end if;
  end loop;
  update public.restore_stages set status = 'ready', expected = coalesce(p_expected, '{}') where id = p_stage;
  return v_counts;
end $$;

-- -----------------------------------------------------------------------------
-- the merge (shared by preview and apply)
-- -----------------------------------------------------------------------------
create or replace function app_private.bk_balances(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old_sub text := current_setting('request.jwt.claim.sub', true); v_old_claims text := current_setting('request.jwt.claims', true); v jsonb;
begin
  -- account_balances() is "for the signed-in user": act as that user for this one statement, then put the caller back
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  select coalesce(jsonb_agg(jsonb_build_object('account_id', b.account_id, 'name', b.name, 'currency_code', b.currency_code,
                                               'balance_minor', b.balance_minor) order by b.account_id), '[]')
    into v from public.account_balances(null, true) b;
  perform set_config('request.jwt.claim.sub', coalesce(v_old_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(v_old_claims, ''), true);
  return v;
end $$;

create or replace function app_private.bk_run(p_user uuid, p_stage uuid, p_mode text, p_dry boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t text; v_pk text[]; v_del boolean; v_join text; v_keys text; v_sets text; v_diff text; v_cnt jsonb := '{}'; c jsonb; n_add int; n_rev int; n_chg int; n_rem int; n_same int;
  v_before jsonb; v_after jsonb; v_trg text[]; x text; i int; v_total_add int := 0;
begin
  if p_mode not in ('replace', 'merge') then raise exception 'validation: mode must be replace or merge' using errcode = '22023'; end if;
  v_before := app_private.bk_balances(p_user);

  -- business-rule triggers off for this transaction only (see header)
  foreach x in array array['user_settings:trg_10_guard', 'account_types:trg_10_guard', 'accounts:trg_10_guard', 'categories:trg_10_guard',
                           'transactions:trg_10_prepare', 'transactions:trg_50_group_check'] loop
    execute format('alter table public.%I disable trigger %I', split_part(x, ':', 1), split_part(x, ':', 2));
  end loop;

  -- pass 1: stage -> temp tables + counts (nothing is modified yet)
  foreach t in array app_private.bk_tables() loop
    v_pk := app_private.bk_pk(t); v_del := app_private.bk_has_col(t, 'deleted_at');
    execute format('drop table if exists pg_temp.bk_src_%s', t);
    execute format($q$create temp table bk_src_%1$s on commit drop as
        select s.* from jsonb_populate_recordset(null::public.%1$I, coalesce((select jsonb_agg(e) from public.restore_stage_rows r, jsonb_array_elements(r.rows) e
                                                                              where r.stage_id = %2$L and r.table_name = %1$L), '[]'::jsonb)) s
        where s.user_id = %3$L$q$, t, p_stage, p_user);
    v_join := (select string_agg(format('l.%1$I = s.%1$I', k), ' and ') from unnest(v_pk) k);
    v_diff := format($q$(to_jsonb(l) - '{seq,version,updated_at}'::text[]) is distinct from (to_jsonb(s) - '{seq,version,updated_at}'::text[])$q$);
    execute format('select count(*) from bk_src_%1$s s where not exists (select 1 from public.%1$I l where l.user_id = %2$L and %3$s)', t, p_user, v_join) into n_add;
    if v_del then
      execute format('select count(*) from bk_src_%1$s s join public.%1$I l on %3$s and l.user_id = %2$L where l.deleted_at is not null and s.deleted_at is null', t, p_user, v_join) into n_rev;
      execute format('select count(*) from bk_src_%1$s s join public.%1$I l on %3$s and l.user_id = %2$L where l.deleted_at is null and %4$s', t, p_user, v_join, v_diff) into n_chg;
      execute format('select count(*) from public.%1$I l where l.user_id = %2$L and l.deleted_at is null and not exists (select 1 from bk_src_%1$s s where %3$s)', t, p_user, v_join) into n_rem;
    else
      n_rev := 0;
      execute format('select count(*) from bk_src_%1$s s join public.%1$I l on %3$s and l.user_id = %2$L where %4$s', t, p_user, v_join, v_diff) into n_chg;
      execute format('select count(*) from public.%1$I l where l.user_id = %2$L and not exists (select 1 from bk_src_%1$s s where %3$s)', t, p_user, v_join) into n_rem;
    end if;
    execute format('select count(*) from bk_src_%s', t) into n_same;
    n_same := n_same - n_add - n_rev - n_chg;
    if p_mode = 'merge' then n_chg := 0; n_rem := 0; n_same := n_same; end if;
    v_cnt := v_cnt || jsonb_build_object(t, jsonb_build_object('in_backup', n_add + n_rev + n_chg + greatest(n_same, 0), 'add', n_add, 'revive', n_rev, 'change', n_chg, 'remove', n_rem, 'unchanged', greatest(n_same, 0)));
  end loop;

  -- pass 2: rows that are not in the backup disappear (soft delete). Children first.
  if p_mode = 'replace' then
    for i in reverse array_length(app_private.bk_tables(), 1) .. 1 loop
      t := (app_private.bk_tables())[i]; v_pk := app_private.bk_pk(t);
      v_join := (select string_agg(format('l.%1$I = s.%1$I', k), ' and ') from unnest(v_pk) k);
      if app_private.bk_has_col(t, 'deleted_at') then
        execute format('update public.%1$I l set deleted_at = now() where l.user_id = %2$L and l.deleted_at is null and not exists (select 1 from bk_src_%1$s s where %3$s)', t, p_user, v_join);
      else
        execute format('delete from public.%1$I l where l.user_id = %2$L and not exists (select 1 from bk_src_%1$s s where %3$s)', t, p_user, v_join);
      end if;
    end loop;
  end if;

  -- pass 3: bring rows in. Parents first.
  foreach t in array app_private.bk_tables() loop
    v_pk := app_private.bk_pk(t); v_del := app_private.bk_has_col(t, 'deleted_at');
    v_keys := (select string_agg(format('%I', k), ', ') from unnest(v_pk) k);
    v_sets := (select string_agg(format('%1$I = excluded.%1$I', a.attname), ', ')
               from pg_attribute a where a.attrelid = ('public.' || t)::regclass and a.attnum > 0 and not a.attisdropped and a.attname <> all (v_pk));
    begin
      if p_mode = 'replace' then
        execute format($q$insert into public.%1$I select * from bk_src_%1$s
                          on conflict (%2$s) do update set %3$s
                          where (to_jsonb(%1$I) - '{seq,version,updated_at}'::text[]) is distinct from (to_jsonb(excluded) - '{seq,version,updated_at}'::text[])$q$, t, v_keys, v_sets);
      elsif v_del then
        execute format($q$insert into public.%1$I select * from bk_src_%1$s where deleted_at is null
                          on conflict (%2$s) do update set %3$s where %1$I.deleted_at is not null$q$, t, v_keys, v_sets);
      else
        execute format('insert into public.%1$I select * from bk_src_%1$s on conflict (%2$s) do nothing', t, v_keys);
      end if;
    exception when unique_violation then
      raise exception 'restore_conflict: % has a live row that clashes with the backup (same unique name/key). Use mode replace, or rename it first.', t using errcode = '23505';
    end;
  end loop;

  foreach x in array array['user_settings:trg_10_guard', 'account_types:trg_10_guard', 'accounts:trg_10_guard', 'categories:trg_10_guard',
                           'transactions:trg_10_prepare', 'transactions:trg_50_group_check'] loop
    execute format('alter table public.%I enable trigger %I', split_part(x, ':', 1), split_part(x, ':', 2));
  end loop;

  v_after := app_private.bk_balances(p_user);
  return jsonb_build_object('mode', p_mode, 'tables', v_cnt,
    'balances', (select coalesce(jsonb_agg(jsonb_build_object('account_id', coalesce(b.value ->> 'account_id', a.value ->> 'account_id'),
                   'name', coalesce(a.value ->> 'name', b.value ->> 'name'), 'currency_code', coalesce(a.value ->> 'currency_code', b.value ->> 'currency_code'),
                   'before_minor', coalesce((b.value ->> 'balance_minor')::bigint, 0), 'after_minor', coalesce((a.value ->> 'balance_minor')::bigint, 0))
                   order by coalesce(a.value ->> 'name', b.value ->> 'name')), '[]')
                 from jsonb_array_elements(v_before) b(value) full join jsonb_array_elements(v_after) a(value) on a.value ->> 'account_id' = b.value ->> 'account_id'));
end $$;

-- dry-run: the real merge, rolled back
create or replace function public.bk_preview(p_stage uuid, p_mode text default 'replace', p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); v jsonb;
begin
  perform app_private.bk_stage_get(p_stage, v_user, array['ready']);
  begin
    v := app_private.bk_run(v_user, p_stage, p_mode, true);
    raise exception using errcode = 'RS001', message = v::text;
  exception when sqlstate 'RS001' then
    return SQLERRM::jsonb || jsonb_build_object('dry_run', true);
  end;
end $$;

-- safety copy of the CURRENT state, kept in the database and recorded in backups_meta
create or replace function public.bk_take_safety(p_user uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); v_payload jsonb; v_id uuid := gen_random_uuid(); v_txt text;
begin
  v_payload := public.bk_export(v_user); v_txt := v_payload::text;
  insert into public.backups_meta (id, user_id, kind, status, taken_at, finished_at, size_bytes, checksum_sha256, path, storage, row_counts)
  values (v_id, v_user, 'pre_restore', 'success', now(), now(), octet_length(v_txt), encode(sha256(convert_to(v_txt, 'UTF8')), 'hex'),
          'db://restore_safety_copies/' || v_id, jsonb_build_object('in_db', true, 'max_seq', (v_payload ->> 'max_seq')::bigint), v_payload -> 'row_counts');
  insert into public.restore_safety_copies (meta_id, user_id, payload) values (v_id, v_user, v_payload);
  return v_id;
end $$;

-- load a safety copy back into a new stage (= "undo the restore")
create or replace function public.bk_stage_from_safety(p_meta uuid, p_user uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); v_pay jsonb; v_stage uuid; t text; v_rows jsonb; v_counts jsonb := '{}';
begin
  select payload into v_pay from public.restore_safety_copies where meta_id = p_meta and user_id = v_user;
  if v_pay is null then raise exception 'not_found: safety copy not found (or older than 30 days)' using errcode = 'P0002'; end if;
  v_stage := public.bk_stage_create(jsonb_build_object('from_safety', p_meta), v_user);
  foreach t in array app_private.bk_tables() loop
    v_rows := v_pay -> 'tables' -> t;
    perform public.bk_stage_put(v_stage, t, coalesce(v_rows, '[]'), v_user);
    v_counts := v_counts || jsonb_build_object(t, jsonb_array_length(coalesce(v_rows, '[]')));
  end loop;
  perform public.bk_stage_seal(v_stage, v_counts, v_user);
  return v_stage;
end $$;

-- the real thing
create or replace function public.bk_apply(p_stage uuid, p_mode text default 'replace', p_safety uuid default null, p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user); m public.backups_meta; v jsonb;
begin
  perform app_private.bk_stage_get(p_stage, v_user, array['ready']);
  select * into m from public.backups_meta where id = p_safety and user_id = v_user;
  if not found or m.kind <> 'pre_restore' or m.status <> 'success' or m.checksum_sha256 is null
     or m.finished_at is null or m.finished_at < now() - interval '60 minutes' then
    raise exception 'safety_backup_required: take a safety backup (less than 60 minutes old) before restoring' using errcode = '55000';
  end if;
  -- the safety backup must still describe the current data: nothing may have changed after it was taken
  if coalesce((m.storage ->> 'max_seq')::bigint, -1) < app_private.bk_current_seq(v_user) then
    raise exception 'safety_backup_required: data changed after the safety backup was taken; take a new one' using errcode = '55000';
  end if;
  v := app_private.bk_run(v_user, p_stage, p_mode, false);
  update public.restore_stages set status = 'applied', applied_at = now(), result = v where id = p_stage;
  return v || jsonb_build_object('dry_run', false, 'safety_backup_id', p_safety);
end $$;

create or replace function public.bk_discard(p_stage uuid, p_user uuid default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := app_private.bk_actor(p_user);
begin
  update public.restore_stages set status = 'discarded' where id = p_stage and user_id = v_user and status in ('loading', 'ready');
  delete from public.restore_stage_rows where stage_id = p_stage and exists (select 1 from public.restore_stages s where s.id = p_stage and s.user_id = v_user);
end $$;

-- -----------------------------------------------------------------------------
-- privileges: callable by signed-in users (acting for themselves) and by the service role (backup job / admin CLI)
-- -----------------------------------------------------------------------------
revoke all on function public.bk_export(uuid), public.bk_stage_create(jsonb, uuid), public.bk_stage_put(uuid, text, jsonb, uuid),
  public.bk_stage_seal(uuid, jsonb, uuid), public.bk_preview(uuid, text, uuid), public.bk_take_safety(uuid),
  public.bk_stage_from_safety(uuid, uuid), public.bk_apply(uuid, text, uuid, uuid), public.bk_discard(uuid, uuid) from public, anon;
grant execute on function public.bk_export(uuid), public.bk_stage_create(jsonb, uuid), public.bk_stage_put(uuid, text, jsonb, uuid),
  public.bk_stage_seal(uuid, jsonb, uuid), public.bk_preview(uuid, text, uuid), public.bk_take_safety(uuid),
  public.bk_stage_from_safety(uuid, uuid), public.bk_apply(uuid, text, uuid, uuid), public.bk_discard(uuid, uuid) to authenticated, service_role;
revoke all on function app_private.bk_tables(), app_private.bk_pk(text), app_private.bk_has_col(text, text), app_private.bk_actor(uuid),
  app_private.bk_current_seq(uuid), app_private.bk_stage_get(uuid, uuid, text[]), app_private.bk_balances(uuid),
  app_private.bk_run(uuid, uuid, text, boolean) from public, anon, authenticated;

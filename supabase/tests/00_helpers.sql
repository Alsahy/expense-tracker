-- =============================================================================
-- Test helpers (plain SQL, no pgTAP needed: runs on local Supabase via psql and
-- on any Postgres). Results go to tap.results; run_tests.mjs prints failures.
-- =============================================================================
create schema if not exists tap;

create table if not exists tap.results (
  id      serial primary key,
  file    text,
  name    text not null,
  ok      boolean not null,
  detail  text
);

create or replace function tap.record(p_name text, p_ok boolean, p_detail text default null)
returns void language plpgsql as $$
begin
  insert into tap.results (file, name, ok, detail)
  values (current_setting('tap.file', true), p_name, p_ok, p_detail);
end $$;

-- is(actual, expected): NULL-safe equality, text-based so it works for any type
create or replace function tap.is(p_name text, p_actual anyelement, p_expected anyelement)
returns void language plpgsql as $$
begin
  perform tap.record(p_name, p_actual is not distinct from p_expected,
    format('expected %L, got %L', p_expected, p_actual));
end $$;

create or replace function tap.ok(p_name text, p_cond boolean, p_detail text default null)
returns void language plpgsql as $$
begin
  perform tap.record(p_name, coalesce(p_cond, false), p_detail);
end $$;

-- throws(sql, sqlstate, message_prefix): the statement must fail with that
-- SQLSTATE and (optionally) a message starting with the given prefix.
create or replace function tap.throws(p_name text, p_sql text, p_sqlstate text default null, p_msg_prefix text default null)
returns void language plpgsql as $$
declare v_state text; v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    perform tap.record(p_name,
      (p_sqlstate is null or v_state = p_sqlstate) and (p_msg_prefix is null or v_msg like p_msg_prefix || '%'),
      format('got [%s] %s', v_state, v_msg));
    return;
  end;
  perform tap.record(p_name, false, 'no error was raised');
end $$;

-- "login": set the JWT claim that auth.uid() reads; optionally switch DB role
create or replace function tap.as_user(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
end $$;

create or replace function tap.new_user(p_email text) returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, email) values (v, p_email);   -- fires seed trigger
  return v;
end $$;

-- fetch ids by name for readable tests
create or replace function tap.acc(p_uid uuid, p_name text) returns uuid language sql stable as $$
  select id from public.accounts where user_id = p_uid and name = p_name and deleted_at is null
$$;
create or replace function tap.cat(p_uid uuid, p_key text) returns uuid language sql stable as $$
  select id from public.categories where user_id = p_uid and system_key = p_key
$$;
create or replace function tap.bal(p_uid uuid, p_name text) returns bigint language sql stable as $$
  select b.balance_minor from public.account_balances(null, true) b
  join public.accounts a on a.id = b.account_id where a.user_id = p_uid and a.name = p_name
$$;

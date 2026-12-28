-- =============================================================================
-- 10 | Accounts management (phase 6)
--   * custom account types      (account_types + accounts.type_id)
--   * per-user enabled currencies (user_currencies + set_currency_enabled)
--   * more currencies in the catalogue
--   * base currency is locked once the user has any transaction
--   * reorder_accounts(): one atomic call for drag & drop
-- =============================================================================

-- ------------------------------------------------------------------ catalogue ---
insert into public.currencies (code, name_ar, symbol, minor_unit_digits, is_active) values
  ('TRY', 'ليرة تركية',       'ل.ت',  2, true),
  ('JOD', 'دينار أردني',      'د.أ',  3, true),
  ('QAR', 'ريال قطري',        'ر.ق',  2, true),
  ('BHD', 'دينار بحريني',     'د.ب',  3, true),
  ('OMR', 'ريال عماني',       'ر.ع',  3, true),
  ('MAD', 'درهم مغربي',       'د.م',  2, true),
  ('TND', 'دينار تونسي',      'د.ت',  3, true),
  ('LYD', 'دينار ليبي',       'د.ل',  3, true),
  ('CNY', 'يوان صيني',        'CN¥',  2, true),
  ('CHF', 'فرنك سويسري',      'CHF',  2, true),
  ('CAD', 'دولار كندي',       'CA$',  2, true),
  ('AUD', 'دولار أسترالي',    'A$',   2, true),
  ('INR', 'روبية هندية',      '₹',    2, true)
on conflict (code) do nothing;

-- --------------------------------------------------------------- account types ---
create table public.account_types (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (length(btrim(name)) between 1 and 60),
  icon        text,
  client_id   uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  seq         bigint not null default nextval('public.sync_seq'),
  version     integer not null default 1,
  constraint account_types_id_user_uk unique (id, user_id),
  constraint account_types_client_uk  unique (user_id, client_id)
);
create unique index account_types_name_uk on public.account_types (user_id, lower(btrim(name))) where deleted_at is null;

-- a custom type is stored as type = 'other' + type_id (the built-in list stays closed)
alter table public.accounts add column type_id uuid;
alter table public.accounts add constraint accounts_type_fk
  foreign key (type_id, user_id) references public.account_types (id, user_id);
alter table public.accounts add constraint accounts_custom_type_ck check (type_id is null or type = 'other');

create or replace function app_private.account_types_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if OLD.deleted_at is null and NEW.deleted_at is not null
     and exists (select 1 from public.accounts a where a.user_id = OLD.user_id and a.type_id = OLD.id and a.deleted_at is null) then
    raise exception 'account_type_in_use: move the accounts to another type first' using errcode = '23514';
  end if;
  return NEW;
end $$;

create trigger trg_00_immutable before update on public.account_types for each row execute function app_private.user_id_immutable();
create trigger trg_10_guard     before update on public.account_types for each row execute function app_private.account_types_guard();
create trigger trg_90_touch     before insert or update on public.account_types for each row execute function app_private.touch_row();
create trigger trg_95_audit     after insert or update or delete on public.account_types for each row execute function app_private.audit_row();

alter table public.account_types enable row level security;
create policy account_types_select on public.account_types for select to authenticated using (user_id = (select auth.uid()));
create policy account_types_insert on public.account_types for insert to authenticated with check (user_id = (select auth.uid()));
create policy account_types_update on public.account_types for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update on public.account_types to authenticated;

-- ------------------------------------------------------------ enabled currencies ---
create table public.user_currencies (
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  currency_code  text not null references public.currencies (code),
  enabled        boolean not null default true,
  updated_at     timestamptz not null default now(),
  primary key (user_id, currency_code)
);
alter table public.user_currencies enable row level security;
create policy user_currencies_select on public.user_currencies for select to authenticated using (user_id = (select auth.uid()));
create policy user_currencies_insert on public.user_currencies for insert to authenticated with check (user_id = (select auth.uid()));
create policy user_currencies_update on public.user_currencies for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update on public.user_currencies to authenticated;

create or replace function app_private.touch_updated_at()
returns trigger language plpgsql as $$ begin NEW.updated_at := now(); return NEW; end $$;
create trigger trg_90_touch before update on public.user_currencies for each row execute function app_private.touch_updated_at();

create or replace function app_private.seed_user_currencies(p_user uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.user_currencies (user_id, currency_code)
  select p_user, c from unnest(array['EGP','USD','SAR','EUR','AED','KWD','GBP']) as c
  on conflict do nothing;
end $$;
revoke execute on function app_private.seed_user_currencies(uuid) from public, anon, authenticated;

-- sign-up and seed_defaults() now seed the currencies too
create or replace function app_private.handle_new_user()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform app_private.seed_user_defaults(NEW.id);
  perform app_private.seed_user_currencies(NEW.id);
  return NEW;
end $$;
create or replace function public.seed_defaults()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform app_private.seed_user_defaults(auth.uid());
  perform app_private.seed_user_currencies(auth.uid());
end $$;

-- existing users
insert into public.user_currencies (user_id, currency_code)
select s.user_id, c from public.user_settings s, unnest(array['EGP','USD','SAR','EUR','AED','KWD','GBP']) as c
on conflict do nothing;

create or replace function public.set_currency_enabled(p_code text, p_enabled boolean)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.currencies where code = p_code) then
    raise exception 'unknown_currency: %', p_code using errcode = '23514';
  end if;
  if p_enabled and not exists (select 1 from public.currencies where code = p_code and is_active) then
    raise exception 'currency_inactive: %', p_code using errcode = '23514';
  end if;
  if not p_enabled then
    if exists (select 1 from public.user_settings s where s.user_id = v_uid and s.base_currency = p_code) then
      raise exception 'base_currency_cannot_disable: %', p_code using errcode = '23514';
    end if;
    if exists (select 1 from public.accounts a where a.user_id = v_uid and a.currency_code = p_code and a.deleted_at is null) then
      raise exception 'currency_in_use: % is used by an account', p_code using errcode = '23514';
    end if;
  end if;
  insert into public.user_currencies (user_id, currency_code, enabled) values (v_uid, p_code, p_enabled)
  on conflict (user_id, currency_code) do update set enabled = excluded.enabled;
end $$;
revoke execute on function public.set_currency_enabled(text, boolean) from public, anon;
grant  execute on function public.set_currency_enabled(text, boolean) to authenticated;

-- ---------------------------------------------------- base currency is locked ---
create or replace function app_private.user_settings_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  perform now() at time zone NEW.timezone;   -- raises 22023 for an unknown zone
  if (TG_OP = 'INSERT' or NEW.base_currency is distinct from OLD.base_currency)
     and not exists (select 1 from public.currencies c where c.code = NEW.base_currency and c.is_active) then
    raise exception 'base_currency_inactive: %', NEW.base_currency using errcode = '23514';
  end if;
  -- every transaction stores its amount in the base currency: changing it later would mix two bases
  if TG_OP = 'UPDATE' and NEW.base_currency is distinct from OLD.base_currency
     and exists (select 1 from public.transactions t where t.user_id = OLD.user_id) then
    raise exception 'base_currency_locked: the base currency cannot change after the first transaction' using errcode = '23514';
  end if;
  return NEW;
end $$;

-- ------------------------------------------------------------------- reorder ---
create or replace function public.reorder_accounts(p_ids uuid[])
returns integer language plpgsql security invoker set search_path = public, pg_temp as $$
declare n integer;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  update public.accounts a set sort_order = (o.ord - 1) * 10
  from unnest(p_ids) with ordinality as o(id, ord)
  where a.id = o.id and a.user_id = auth.uid() and a.deleted_at is null
    and a.sort_order is distinct from (o.ord - 1) * 10;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.reorder_accounts(uuid[]) from public, anon;
grant  execute on function public.reorder_accounts(uuid[]) to authenticated;

-- realtime
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'account_types') then
    alter publication supabase_realtime add table public.account_types;
  end if;
end $$;

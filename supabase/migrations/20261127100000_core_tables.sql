-- =============================================================================
-- 01 | Core tables
-- Money rule: every amount is a bigint in the *minor unit* of its currency
-- (piasters, cents, halalas, fils ...). Exchange rates are numeric(20,10) and
-- always mean: 1 unit of from_currency = rate units of to_currency.
-- All tables carry user_id (single user today, multi-user ready - N-17).
-- =============================================================================

create schema if not exists app_private;   -- trigger/internal functions, NOT exposed through the API
revoke all on schema app_private from public;

-- Monotonic change counter used for delta sync (ADR-002). Set by trigger on every write.
create sequence if not exists public.sync_seq as bigint;

-- -----------------------------------------------------------------------------
-- currencies (global reference data)
-- -----------------------------------------------------------------------------
create table public.currencies (
  code               text primary key check (code ~ '^[A-Z]{3}$'),
  name_ar            text not null,
  symbol             text not null,
  minor_unit_digits  smallint not null check (minor_unit_digits between 0 and 4),
  is_active          boolean not null default true
);

-- -----------------------------------------------------------------------------
-- user_settings
-- -----------------------------------------------------------------------------
create table public.user_settings (
  user_id        uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  base_currency  text not null default 'EGP' references public.currencies (code),
  timezone       text not null default 'Africa/Cairo',
  display_prefs  jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  seq            bigint not null default nextval('public.sync_seq'),
  version        integer not null default 1
);

-- -----------------------------------------------------------------------------
-- accounts (money containers: cash, wallets, cards, ...)
-- -----------------------------------------------------------------------------
create table public.accounts (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name                   text not null check (length(btrim(name)) between 1 and 100),
  type                   text not null check (type in
                           ('cash','wallet','card','bank','prepaid','savings_circle','custody','other')),
  currency_code          text not null references public.currencies (code),
  opening_balance_minor  bigint not null default 0,
  is_active              boolean not null default true,
  sort_order             integer not null default 0,
  icon                   text,
  color                  text check (color is null or color ~ '^#[0-9A-Fa-f]{6}$'),
  client_id              uuid,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  deleted_at             timestamptz,
  seq                    bigint not null default nextval('public.sync_seq'),
  version                integer not null default 1,
  constraint accounts_id_user_uk unique (id, user_id),      -- target for composite FKs (same-user guarantee)
  constraint accounts_client_uk  unique (user_id, client_id)
);
create unique index accounts_name_uk on public.accounts (user_id, lower(name)) where deleted_at is null;

-- -----------------------------------------------------------------------------
-- categories
-- exclude_from_totals: flows that are not "ordinary" spending/income (savings,
-- lending/borrowing, balance adjustments) - shown separately in analytics.
-- system_key: stable identity of seeded categories (the app can find "fees").
-- -----------------------------------------------------------------------------
create table public.categories (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name                 text not null check (length(btrim(name)) between 1 and 100),
  kind                 text not null check (kind in ('expense','income')),
  icon                 text,
  color                text check (color is null or color ~ '^#[0-9A-Fa-f]{6}$'),
  parent_id            uuid,
  is_active            boolean not null default true,
  sort_order           integer not null default 0,
  exclude_from_totals  boolean not null default false,
  is_system            boolean not null default false,
  system_key           text,
  client_id            uuid,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  deleted_at           timestamptz,
  seq                  bigint not null default nextval('public.sync_seq'),
  version              integer not null default 1,
  constraint categories_id_user_uk unique (id, user_id),
  constraint categories_client_uk  unique (user_id, client_id),
  constraint categories_parent_fk  foreign key (parent_id, user_id)
                                   references public.categories (id, user_id),
  constraint categories_no_self_parent check (parent_id is null or parent_id <> id)
);
create unique index categories_name_uk       on public.categories (user_id, kind, lower(name)) where deleted_at is null;
create unique index categories_system_key_uk on public.categories (user_id, system_key)        where system_key is not null;

-- -----------------------------------------------------------------------------
-- exchange_rates (per user; manual or from an API)
-- -----------------------------------------------------------------------------
create table public.exchange_rates (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  from_currency   text not null references public.currencies (code),
  to_currency     text not null references public.currencies (code),
  rate            numeric(20,10) not null check (rate > 0),
  effective_date  date not null default current_date,
  source          text not null default 'manual' check (source in ('manual','api')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  seq             bigint not null default nextval('public.sync_seq'),
  version         integer not null default 1,
  constraint exchange_rates_distinct_ccy check (from_currency <> to_currency)
);
create unique index exchange_rates_uk on public.exchange_rates
  (user_id, from_currency, to_currency, effective_date) where deleted_at is null;

-- -----------------------------------------------------------------------------
-- transactions
--   * amount_minor       : in the currency of account_id
--   * fx_rate_to_base /
--     amount_base_minor  : stored AT RECORDING TIME and never silently recomputed
--                          (historical reports use these - requirement 3.2)
--   * transfer           : leaves account_id for amount_minor (+ fee_minor, same
--                          currency as the source) and enters to_account_id as
--                          to_amount_minor (in the destination currency)
--   * group_id           : parts of one split payment (each part = one row)
-- NOT NULL columns without defaults (currency_code, fx_rate_to_base,
-- base_currency_code, amount_base_minor, occurred_on) are filled by the
-- BEFORE trigger tx_prepare() so a caller can omit them.
-- -----------------------------------------------------------------------------
create table public.transactions (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind                 text not null check (kind in ('income','expense','transfer')),
  amount_minor         bigint not null check (amount_minor > 0),
  currency_code        text not null references public.currencies (code),
  fx_rate_to_base      numeric(20,10) not null check (fx_rate_to_base > 0),
  base_currency_code   text not null references public.currencies (code),
  amount_base_minor    bigint not null check (amount_base_minor >= 0),
  account_id           uuid not null,
  to_account_id        uuid,
  to_amount_minor      bigint check (to_amount_minor is null or to_amount_minor > 0),
  fee_minor            bigint not null default 0 check (fee_minor >= 0),
  fee_base_minor       bigint not null default 0 check (fee_base_minor >= 0),
  category_id          uuid,
  occurred_on          date not null,
  note                 text check (note is null or length(note) <= 2000),
  group_id             uuid,
  client_id            uuid,
  needs_review         boolean not null default false,
  needs_review_reason  text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  deleted_at           timestamptz,
  seq                  bigint not null default nextval('public.sync_seq'),
  version              integer not null default 1,
  constraint transactions_account_fk    foreign key (account_id, user_id)    references public.accounts   (id, user_id),
  constraint transactions_to_account_fk foreign key (to_account_id, user_id) references public.accounts   (id, user_id),
  constraint transactions_category_fk   foreign key (category_id, user_id)   references public.categories (id, user_id),
  constraint transactions_client_uk     unique (user_id, client_id),
  constraint transactions_transfer_shape check (
       (kind = 'transfer' and to_account_id is not null and to_account_id <> account_id
                          and to_amount_minor is not null and category_id is null)
    or (kind <> 'transfer' and to_account_id is null and to_amount_minor is null
                           and fee_minor = 0 and fee_base_minor = 0)
  ),
  constraint transactions_group_not_transfer check (group_id is null or kind <> 'transfer')
);

-- -----------------------------------------------------------------------------
-- audit_log (written only by trigger; no FK on user_id so user deletion cascades cleanly)
-- -----------------------------------------------------------------------------
create table public.audit_log (
  id          bigint generated always as identity primary key,
  user_id     uuid not null,
  table_name  text not null,
  row_id      uuid,
  op          text not null check (op in ('INSERT','UPDATE','DELETE')),
  old_row     jsonb,
  new_row     jsonb,
  changed_at  timestamptz not null default now(),
  changed_by  uuid
);

-- -----------------------------------------------------------------------------
-- backups_meta (written by the backup job with the service role;
-- the app may only insert a 'requested' manual backup)
-- -----------------------------------------------------------------------------
create table public.backups_meta (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind             text not null default 'daily' check (kind in ('daily','monthly','manual','pre_restore')),
  status           text not null default 'running' check (status in ('requested','running','success','failed')),
  taken_at         timestamptz not null default now(),
  finished_at      timestamptz,
  size_bytes       bigint check (size_bytes is null or size_bytes >= 0),
  checksum_sha256  text check (checksum_sha256 is null or checksum_sha256 ~ '^[0-9a-f]{64}$'),
  path             text,
  storage          jsonb not null default '{}'::jsonb,    -- extra locations: drive id, repo path, sheet id ...
  row_counts       jsonb not null default '{}'::jsonb,
  error            text,
  created_at       timestamptz not null default now(),
  constraint backups_success_has_proof check
    (status <> 'success' or (checksum_sha256 is not null and size_bytes is not null))
);

-- -----------------------------------------------------------------------------
-- Indexes
-- -----------------------------------------------------------------------------
create index transactions_user_date_idx   on public.transactions (user_id, occurred_on desc) where deleted_at is null;
create index transactions_user_cat_idx    on public.transactions (user_id, category_id)      where deleted_at is null;
create index transactions_account_idx     on public.transactions (account_id);
create index transactions_to_account_idx  on public.transactions (to_account_id)             where to_account_id is not null;
create index transactions_group_idx       on public.transactions (user_id, group_id)         where group_id is not null;
create index transactions_category_idx    on public.transactions (category_id)               where category_id is not null;

-- delta-sync pull: WHERE user_id = ? AND seq > ?
create index transactions_sync_idx   on public.transactions   (user_id, seq);
create index accounts_sync_idx       on public.accounts       (user_id, seq);
create index categories_sync_idx     on public.categories     (user_id, seq);
create index exchange_rates_sync_idx on public.exchange_rates (user_id, seq);
create index user_settings_sync_idx  on public.user_settings  (user_id, seq);

create index accounts_user_order_idx on public.accounts (user_id, sort_order) where deleted_at is null;
create index audit_log_row_idx       on public.audit_log (user_id, table_name, row_id, changed_at desc);
create index backups_meta_user_idx   on public.backups_meta (user_id, taken_at desc);

-- 01 | seed data, constraints, guards, idempotency, versioning, audit
do $$
declare
  u uuid; v uuid; d date;
  cash uuid; wal uuid; visa uuid; food uuid; sal uuid; fees uuid;
  t public.transactions; t2 public.transactions; r jsonb;
  cid uuid := gen_random_uuid();
  tmp uuid; n bigint; seq1 bigint;
begin
  perform set_config('tap.file', '01_seed_constraints_guards', false);
  u := tap.new_user('seed@test');
  v := tap.new_user('other@test');
  perform tap.as_user(u);
  d := public.user_today();

  -- ---------------------------------------------------------------- seed ----
  perform tap.is('seed: settings row, base currency EGP', (select base_currency from public.user_settings where user_id = u), 'EGP'::text);
  perform tap.is('seed: timezone Africa/Cairo',           (select timezone from public.user_settings where user_id = u), 'Africa/Cairo'::text);
  perform tap.is('seed: 3 default accounts',              (select count(*) from public.accounts where user_id = u), 3::bigint);
  perform tap.is('seed: account names/order',             (select string_agg(name, ',' order by sort_order) from public.accounts where user_id = u), 'كاش,محفظة موبايل,فيزا'::text);
  perform tap.is('seed: 15 expense categories',           (select count(*) from public.categories where user_id = u and kind = 'expense'), 15::bigint);
  perform tap.is('seed: 8 income categories',             (select count(*) from public.categories where user_id = u and kind = 'income'), 8::bigint);
  perform tap.is('seed: 14 requested expense categories are present',
    (select count(*) from public.categories where user_id = u and kind = 'expense' and system_key <> 'adjust_expense'), 14::bigint);
  perform tap.ok('seed: "رسوم ومصاريف عامة" exists and is a system category',
    exists (select 1 from public.categories where user_id = u and name = 'رسوم ومصاريف عامة' and is_system));
  perform tap.ok('seed: debts/savings/adjustments excluded from totals',
    (select bool_and(exclude_from_totals) from public.categories where user_id = u
       and system_key in ('debts','debts_in','savings','adjust_expense','adjust_income')));
  perform tap.ok('seed: ordinary categories are NOT excluded',
    (select not bool_or(exclude_from_totals) from public.categories where user_id = u
       and system_key in ('transport','food','groceries','salary','fees')));
  perform tap.is('seed: 21 currencies, 20 active',         (select count(*) filter (where is_active) from public.currencies), 20::bigint);
  perform tap.is('seed: minor digits EGP/KWD/JPY',
    (select string_agg(code || '=' || minor_unit_digits, ',' order by code) from public.currencies where code in ('EGP','KWD','JPY')),
    'EGP=2,JPY=0,KWD=3'::text);

  perform public.seed_defaults();
  perform tap.is('seed: idempotent (accounts)',   (select count(*) from public.accounts where user_id = u), 3::bigint);
  perform tap.is('seed: idempotent (categories)', (select count(*) from public.categories where user_id = u), 23::bigint);
  perform tap.is('seed: the other user got their own separate set', (select count(*) from public.categories where user_id = v), 23::bigint);

  cash := tap.acc(u, 'كاش'); wal := tap.acc(u, 'محفظة موبايل'); visa := tap.acc(u, 'فيزا');
  food := tap.cat(u, 'food'); sal := tap.cat(u, 'salary'); fees := tap.cat(u, 'fees');

  -- ------------------------------------------------- basic create + defaults --
  t := public.create_transaction(jsonb_build_object('client_id', cid, 'kind', 'expense',
        'account_id', cash, 'amount_minor', 1000, 'category_id', food));
  perform tap.is('create: currency copied from account', t.currency_code, 'EGP'::text);
  perform tap.is('create: base currency copied from settings', t.base_currency_code, 'EGP'::text);
  perform tap.is('create: same-currency rate is 1', t.fx_rate_to_base, 1::numeric);
  perform tap.is('create: base amount = amount', t.amount_base_minor, 1000::bigint);
  perform tap.is('create: occurred_on defaults to user today', t.occurred_on, d);
  perform tap.is('create: version starts at 1', t.version, 1);
  perform tap.is('create: user_id taken from auth.uid()', t.user_id, u);

  -- ------------------------------------------------------------ idempotency --
  t2 := public.create_transaction(jsonb_build_object('client_id', cid, 'kind', 'expense',
        'account_id', cash, 'amount_minor', 1000, 'category_id', food));
  perform tap.is('idempotent: retry returns the same id', t2.id, t.id);
  perform tap.is('idempotent: only one row stored', (select count(*) from public.transactions where client_id = cid), 1::bigint);

  -- --------------------------------------------------------- check constraints
  perform tap.throws('amount 0 rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',%L,'amount_minor',0))$q$, cash), '23514');
  perform tap.throws('negative amount rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',%L,'amount_minor',-5))$q$, cash), '23514');
  perform tap.throws('unknown kind rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','gift','account_id',%L,'amount_minor',5))$q$, cash), '23514');
  perform tap.throws('expense with income category rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',%L,'amount_minor',5,'category_id',%L))$q$, cash, sal),
    '23514', 'category_kind_mismatch');
  perform tap.throws('transfer to the same account rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','transfer','account_id',%L,'to_account_id',%L,'amount_minor',5))$q$, cash, cash), '23514');
  perform tap.throws('transfer with a category rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','transfer','account_id',%L,'to_account_id',%L,'amount_minor',5,'category_id',%L))$q$, cash, wal, food), '23514');
  perform tap.throws('expense with to_account rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',%L,'to_account_id',%L,'amount_minor',5))$q$, cash, wal), '23514');
  perform tap.throws('transaction currency must match its account (requirement 3.1)',
    format($q$insert into public.transactions (kind, account_id, amount_minor, currency_code) values ('expense', %L, 100, 'USD')$q$, cash),
    '23514', 'currency_mismatch');
  perform tap.throws('unknown account rejected',
    $q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',gen_random_uuid(),'amount_minor',5))$q$,
    '23503', 'account_not_found');
  perform tap.throws('unknown category rejected',
    format($q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',%L,'amount_minor',5,'category_id',gen_random_uuid()))$q$, cash),
    '23503', 'category_not_found');

  -- another user's account can never be used (cross-user isolation at data level)
  perform tap.as_user(v);
  perform tap.throws('cannot spend from someone else''s account',
    format($q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',%L,'amount_minor',5))$q$, cash),
    '23503', 'account_not_found');
  perform tap.as_user(u);

  -- ---------------------------------------------------- versioning / audit ----
  select seq into seq1 from public.transactions where id = t.id;
  r := public.update_transaction(t.id, '{"amount_minor":2000}'::jsonb);
  perform tap.is('update: amount changed', (r -> 'row' ->> 'amount_minor')::bigint, 2000::bigint);
  perform tap.is('update: version bumped to 2', (r -> 'row' ->> 'version')::int, 2);
  perform tap.ok('update: seq moved forward (delta-sync cursor)', (r -> 'row' ->> 'seq')::bigint > seq1);
  perform tap.is('update: no conflict without base_version', (r ->> 'conflict')::boolean, false);
  perform tap.is('update: base amount recomputed', (r -> 'row' ->> 'amount_base_minor')::bigint, 2000::bigint);

  r := public.update_transaction(t.id, '{"note":"from phone"}'::jsonb, 1);   -- stale: stored version is 2
  perform tap.is('update: stale base_version => conflict flag', (r ->> 'conflict')::boolean, true);
  perform tap.is('update: last write still wins', (r -> 'row' ->> 'note'), 'from phone'::text);
  r := public.update_transaction(t.id, jsonb_build_object('note', null, 'category_id', null));
  perform tap.ok('update: present key with null clears the column',
    (r -> 'row' ->> 'note') is null and (r -> 'row' ->> 'category_id') is null);

  perform tap.is('audit: insert recorded', (select count(*) from public.audit_log where row_id = t.id and op = 'INSERT'), 1::bigint);
  perform tap.is('audit: 3 updates recorded', (select count(*) from public.audit_log where row_id = t.id and op = 'UPDATE'), 3::bigint);
  perform tap.is('audit: first update kept the OLD amount',
    (select old_row ->> 'amount_minor' from public.audit_log where row_id = t.id and op = 'UPDATE' order by id limit 1), '1000'::text);
  perform tap.throws('cannot change user_id',
    format($q$update public.transactions set user_id = %L where id = %L$q$, v, t.id), '23514', 'user_id_immutable');

  -- ----------------------------------------------------------- account guards -
  perform tap.throws('account currency locked once it has transactions',
    format($q$update public.accounts set currency_code = 'USD' where id = %L$q$, cash), '23514', 'account_currency_locked');
  perform tap.throws('cannot soft-delete an account with live transactions',
    format($q$update public.accounts set deleted_at = now() where id = %L$q$, cash), '23514', 'account_has_transactions');
  perform tap.throws('cannot hard-delete an account with transactions (FK)',
    format($q$delete from public.accounts where id = %L$q$, cash), '23503');
  perform tap.throws('duplicate account name rejected',
    $q$insert into public.accounts (name, type, currency_code) values ('كاش', 'cash', 'EGP')$q$, '23505');
  perform tap.throws('inactive currency (JPY) rejected for a new account',
    $q$insert into public.accounts (name, type, currency_code) values ('ين', 'cash', 'JPY')$q$, '23514', 'currency_inactive');
  perform tap.throws('unknown account type rejected',
    $q$insert into public.accounts (name, type, currency_code) values ('x', 'crypto', 'EGP')$q$, '23514');

  insert into public.accounts (name, type, currency_code) values ('مؤقت', 'other', 'EGP') returning id into tmp;
  update public.accounts set deleted_at = now() where id = tmp;
  perform tap.ok('account without transactions can be soft-deleted', exists (select 1 from public.accounts where id = tmp and deleted_at is not null));
  insert into public.accounts (name, type, currency_code) values ('مؤقت', 'other', 'EGP');
  perform tap.ok('a deleted account name can be reused', true);
  insert into public.accounts (name, type, currency_code) values ('بلا حركة', 'other', 'EGP') returning id into tmp;
  delete from public.accounts where id = tmp;
  perform tap.ok('account without transactions can be hard-deleted', not exists (select 1 from public.accounts where id = tmp));

  -- ---------------------------------------- archived account / category (E-08)
  update public.accounts set is_active = false where id = wal;
  perform tap.is('balances: archived account hidden by default', (select count(*) from public.account_balances() where account_id = wal), 0::bigint);
  perform tap.is('balances: archived account visible on request', (select count(*) from public.account_balances(null, true) where account_id = wal), 1::bigint);
  t := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', wal, 'amount_minor', 300));
  perform tap.ok('offline entry on an archived account is accepted but flagged',
    t.needs_review and t.needs_review_reason = 'account_inactive');
  r := public.update_transaction(t.id, '{"needs_review":false}'::jsonb);
  perform tap.ok('needs_review can be cleared after review', not (r -> 'row' ->> 'needs_review')::boolean and (r -> 'row' ->> 'needs_review_reason') is null);
  update public.accounts set is_active = true where id = wal;

  update public.categories set is_active = false where id = food;
  t := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', cash, 'amount_minor', 100, 'category_id', food));
  perform tap.ok('entry on a deactivated category is accepted but flagged', t.needs_review and t.needs_review_reason = 'category_inactive');
  update public.categories set is_active = true where id = food;

  -- ---------------------------------------------------------- category guards -
  perform tap.throws('system category cannot be deleted',
    format($q$update public.categories set deleted_at = now() where id = %L$q$, fees), '23514', 'category_is_system');
  insert into public.categories (name, kind) values ('مخصصة', 'expense') returning id into tmp;
  perform public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', cash, 'amount_minor', 100, 'category_id', tmp));
  perform tap.throws('category with live transactions cannot be deleted',
    format($q$update public.categories set deleted_at = now() where id = %L$q$, tmp), '23514', 'category_has_transactions');
  perform tap.throws('duplicate category name (same kind) rejected',
    $q$insert into public.categories (name, kind) values ('مواصلات', 'expense')$q$, '23505');
  perform tap.throws('category cannot be its own parent',
    format($q$update public.categories set parent_id = id where id = %L$q$, tmp), '23514');

  -- ------------------------------------------------- settings + backups_meta --
  perform tap.throws('base currency must be active',
    $q$update public.user_settings set base_currency = 'JPY'$q$, '23514', 'base_currency_inactive');
  perform tap.throws('time zone must exist',
    $q$update public.user_settings set timezone = 'Mars/Olympus'$q$);
  perform tap.throws('a "success" backup needs checksum and size',
    $q$insert into public.backups_meta (kind, status) values ('daily', 'success')$q$, '23514');
  insert into public.backups_meta (kind, status, checksum_sha256, size_bytes, path)
  values ('daily', 'success', repeat('a', 64), 12345, 'backups/2026-11-27.json.age');
  perform tap.ok('a valid backup record is accepted', exists (select 1 from public.backups_meta where user_id = u and status = 'success'));
end $$;

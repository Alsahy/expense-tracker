-- 06 | Accounts management: custom types, enabled currencies, base currency lock, reorder,
--      delete-vs-archive, overdraft is allowed.
do $$
declare
  a uuid; b uuid; cash uuid; wallet uuid; visa uuid; t1 uuid; usd uuid; n integer; ord_before text;
begin
  perform set_config('tap.file', '06_accounts_management', false);
  a := tap.new_user('mgmt-a@test'); b := tap.new_user('mgmt-b@test');
  cash := tap.acc(a, 'كاش'); wallet := tap.acc(a, 'محفظة موبايل'); visa := tap.acc(a, 'فيزا');

  perform tap.is('catalogue now has 21 currencies', (select count(*) from public.currencies), 21::bigint);
  perform tap.is('new users get 7 enabled currencies', (select count(*) from public.user_currencies where user_id = a and enabled), 7::bigint);

  perform tap.as_user(a);
  set local role authenticated;

  -- ---------------- custom account types
  insert into public.account_types (name, icon) values ('جمعية شغل', 'piggy-bank') returning id into t1;
  perform tap.ok('custom type created', t1 is not null);
  perform tap.throws('duplicate type name refused', $q$insert into public.account_types (name) values ('جمعية شغل')$q$, '23505');
  perform tap.throws('type name duplicate ignoring surrounding spaces', $q$insert into public.account_types (name) values (' جمعية شغل ')$q$, '23505');
  insert into public.accounts (name, type, type_id, currency_code, opening_balance_minor) values ('جمعية الشغل', 'other', t1, 'EGP', 100000) returning id into usd;
  perform tap.is('account stores the custom type', (select type_id from public.accounts where id = usd), t1);
  perform tap.throws('custom type requires type = other',
    format($q$insert into public.accounts (name, type, type_id, currency_code) values ('x','cash',%L,'EGP')$q$, t1), '23514');
  perform tap.throws('type in use cannot be deleted',
    format($q$update public.account_types set deleted_at = now() where id = %L$q$, t1), '23514', 'account_type_in_use');
  update public.accounts set deleted_at = now() where id = usd;
  update public.account_types set deleted_at = now() where id = t1;
  perform tap.ok('unused type can be removed', (select deleted_at is not null from public.account_types where id = t1));

  -- ---------------- type of another user is not usable
  reset role; perform tap.as_user(b); set local role authenticated;
  perform tap.is('B sees no types of A', (select count(*) from public.account_types), 0::bigint);
  reset role; perform tap.as_user(a); set local role authenticated;

  -- ---------------- enabled currencies
  perform public.set_currency_enabled('TRY', true);
  perform tap.ok('TRY enabled', (select enabled from public.user_currencies where user_id = a and currency_code = 'TRY'));
  perform tap.throws('cannot enable an inactive currency (JPY)', $q$select public.set_currency_enabled('JPY', true)$q$, '23514', 'currency_inactive');
  perform tap.throws('unknown currency', $q$select public.set_currency_enabled('ZZZ', true)$q$, '23514', 'unknown_currency');
  perform tap.throws('cannot disable the base currency', $q$select public.set_currency_enabled('EGP', false)$q$, '23514', 'base_currency_cannot_disable');
  perform public.set_currency_enabled('TRY', false);
  perform tap.ok('TRY disabled again', not (select enabled from public.user_currencies where user_id = a and currency_code = 'TRY'));
  insert into public.accounts (name, type, currency_code) values ('فيزا دولار', 'card', 'USD') returning id into usd;
  perform tap.throws('cannot disable a currency used by an account', $q$select public.set_currency_enabled('USD', false)$q$, '23514', 'currency_in_use');

  -- ---------------- base currency lock
  update public.user_settings set base_currency = 'USD' where user_id = a;
  perform tap.is('base currency can change BEFORE any transaction', (select base_currency from public.user_settings where user_id = a), 'USD'::text);
  update public.user_settings set base_currency = 'EGP' where user_id = a;
  perform public.create_transaction(jsonb_build_object('kind','income','account_id',cash,'amount_minor',1000));
  perform tap.throws('base currency locked after the first transaction',
    $q$update public.user_settings set base_currency = 'USD'$q$, '23514', 'base_currency_locked');

  -- ---------------- delete vs archive
  perform tap.throws('account with transactions cannot be deleted',
    format($q$update public.accounts set deleted_at = now() where id = %L$q$, cash), '23514', 'account_has_transactions');
  update public.accounts set is_active = false where id = cash;
  perform tap.ok('...but it can be archived', not (select is_active from public.accounts where id = cash));
  update public.accounts set is_active = true where id = cash;
  perform tap.throws('currency of an account with transactions is locked',
    format($q$update public.accounts set currency_code = 'USD' where id = %L$q$, cash), '23514', 'account_currency_locked');
  update public.accounts set currency_code = 'EUR' where id = usd;
  perform tap.is('currency of an account WITHOUT transactions can change', (select currency_code from public.accounts where id = usd), 'EUR');

  -- ---------------- overdraft is allowed (a warning in the app, never a block)
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',wallet,'amount_minor',999999));
  perform tap.ok('balance may go negative', (select balance_minor < 0 from public.account_balances(null, false) where account_id = wallet));
  perform public.create_transaction(jsonb_build_object('kind','transfer','account_id',wallet,'to_account_id',visa,'amount_minor',5000));
  perform tap.ok('transfer larger than the balance is accepted', true);

  -- ---------------- reorder
  n := public.reorder_accounts(array[visa, wallet, cash]);
  perform tap.is('reorder touches the 3 accounts whose position changed', n, 3);
  perform tap.is('first is visa', (select id from public.accounts where id in (visa, wallet, cash) order by sort_order limit 1), visa);
  perform tap.is('reorder is idempotent (0 rows when nothing changes)', public.reorder_accounts(array[visa, wallet, cash]), 0);
  reset role; perform tap.as_user(b); set local role authenticated;
  perform tap.is('B cannot reorder A''s accounts', public.reorder_accounts(array[cash, wallet, visa]), 0);
  reset role;
end $$;

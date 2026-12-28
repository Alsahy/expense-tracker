-- 04 | multi-currency balance overview, explicit re-valuation, rate deletion,
--      and the delta-sync cursor (seq)
do $$
declare
  u uuid; d date; cash uuid; usd uuid; sar uuid; eur uuid; sal uuid;
  t public.transactions; a public.transactions; b public.transactions;
  s0 bigint; n integer; rc record; rt record; seq_a bigint; seq_b bigint;
begin
  perform set_config('tap.file', '04_summary_recompute_sync', false);
  u := tap.new_user('summary@test');
  perform tap.as_user(u);
  d := public.user_today();
  cash := tap.acc(u, 'كاش'); sal := tap.cat(u, 'salary');
  update public.accounts set opening_balance_minor = 100000 where id = cash;                       -- 1000.00 EGP
  insert into public.accounts (name, type, currency_code, opening_balance_minor) values ('دولار', 'card',   'USD', 20000)  returning id into usd;  -- $200.00
  insert into public.accounts (name, type, currency_code, opening_balance_minor) values ('ريال',  'wallet', 'SAR', 50000)  returning id into sar;  -- 500.00 SAR

  -- ----------------------------------------------- overview with missing rates
  perform tap.is('summary: one row per currency', (select count(*) from public.balance_summary()), 3::bigint);
  perform tap.is('summary: base currency row comes first', (select currency_code from public.balance_summary() limit 1), 'EGP'::text);
  perform tap.ok('summary: currency without a rate is flagged, not guessed',
    (select rate_missing and balance_base_minor is null from public.balance_summary() where currency_code = 'USD'));
  select * into rt from public.balance_total_base();
  perform tap.is('total: only converted currencies are summed', rt.total_base_minor, 100000::bigint);
  perform tap.is('total: reports how many currencies lack a rate', rt.currencies_missing, 2);
  perform tap.is('total: expressed in the base currency', rt.base_currency, 'EGP'::text);

  -- ------------------------------------------------ latest rate wins (not date of tx)
  perform public.upsert_exchange_rate('USD', 'EGP', 50, d - 3);
  perform public.upsert_exchange_rate('USD', 'EGP', 52, d - 1);
  perform public.upsert_exchange_rate('SAR', 'EGP', 13, d);
  select * into rt from public.balance_total_base();
  perform tap.is('total: $200 x 52 + 500 SAR x 13 + 1000 EGP = 17,900.00 EGP', rt.total_base_minor, 1790000::bigint);
  perform tap.is('total: nothing missing any more', rt.currencies_missing, 0);
  perform tap.is('total: oldest rate date is exposed (staleness warning)', rt.oldest_rate_date, d - 1);
  perform tap.is('summary: per-currency native balance is kept (USD)', (select balance_minor from public.balance_summary() where currency_code = 'USD'), 20000::bigint);
  perform tap.is('summary: USD converted at the latest rate', (select balance_base_minor from public.balance_summary() where currency_code = 'USD'), 1040000::bigint);
  perform tap.is('summary: rate date shown per currency', (select rate_date from public.balance_summary() where currency_code = 'USD'), d - 1);

  -- inverse-only rate (EGP -> EUR defined, EUR -> EGP derived)
  insert into public.accounts (name, type, currency_code, opening_balance_minor) values ('يورو', 'bank', 'EUR', 1000) returning id into eur;
  perform public.upsert_exchange_rate('EGP', 'EUR', 0.02, d);
  perform tap.is('summary: a rate stored in the opposite direction is inverted (10 EUR = 500 EGP)',
    (select balance_base_minor from public.balance_summary() where currency_code = 'EUR'), 50000::bigint);

  -- deleting a rate falls back to the previous one
  update public.exchange_rates set deleted_at = now() where user_id = u and from_currency = 'USD' and effective_date = d - 1;
  perform tap.is('rate deleted: lookup falls back to the older rate', public.get_fx_rate('USD', 'EGP', null), 50::numeric);

  -- ----------------------------------------------- explicit re-valuation (E-11)
  t := public.create_transaction(jsonb_build_object('kind', 'income', 'account_id', usd,
         'amount_minor', 100000, 'category_id', sal, 'occurred_on', d - 3));
  perform tap.is('recompute: recorded at 50', t.amount_base_minor, 5000000::bigint);
  perform public.upsert_exchange_rate('USD', 'EGP', 70, d - 3);          -- the rate of that day is corrected
  perform tap.is('recompute: editing a rate does NOT touch the stored transaction',
    (select amount_base_minor from public.transactions where id = t.id), 5000000::bigint);

  select * into rc from public.recompute_transaction_fx(d - 5, d, false);
  perform tap.is('recompute preview: 1 transaction affected', rc.tx_count, 1);
  perform tap.is('recompute preview: before', rc.base_before_minor, 5000000::bigint);
  perform tap.is('recompute preview: after',  rc.base_after_minor,  7000000::bigint);
  perform tap.is('recompute preview: changed nothing', (select amount_base_minor from public.transactions where id = t.id), 5000000::bigint);

  select * into rc from public.recompute_transaction_fx(d - 5, d, true);
  perform tap.is('recompute apply: base amount updated', (select amount_base_minor from public.transactions where id = t.id), 7000000::bigint);
  perform tap.is('recompute apply: stored rate updated',  (select fx_rate_to_base from public.transactions where id = t.id), 70::numeric);
  select * into rc from public.recompute_transaction_fx(d - 5, d, true);
  perform tap.is('recompute apply: idempotent (second run affects nothing)', rc.tx_count, 0);
  perform tap.ok('recompute apply: the old value is kept in the audit log',
    exists (select 1 from public.audit_log where row_id = t.id and op = 'UPDATE' and (old_row ->> 'amount_base_minor') = '5000000'));

  -- ---------------------------------------------------- delta-sync cursor -----
  select coalesce(max(seq), 0) into s0 from (
    select seq from public.transactions where user_id = u union all
    select seq from public.accounts where user_id = u union all
    select seq from public.categories where user_id = u union all
    select seq from public.exchange_rates where user_id = u) x;

  a := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', cash, 'amount_minor', 100));
  b := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', cash, 'amount_minor', 200));
  perform public.update_transaction(a.id, '{"note":"edited"}'::jsonb);
  perform tap.is('sync: a pull "seq > cursor" returns exactly the 2 changed rows',
    (select count(*) from public.transactions where user_id = u and seq > s0), 2::bigint);
  select seq into seq_a from public.transactions where id = a.id;
  select seq into seq_b from public.transactions where id = b.id;
  perform tap.ok('sync: the edited row carries the newest seq', seq_a > seq_b);

  perform public.delete_transaction(b.id);
  select seq into seq_b from public.transactions where id = b.id;
  perform tap.ok('sync: a soft delete is a change too (tombstone gets a new seq)', seq_b > seq_a);
  perform tap.ok('sync: tombstone is visible to the pull (deleted_at set)',
    exists (select 1 from public.transactions where user_id = u and seq > seq_a and id = b.id and deleted_at is not null));
  perform tap.ok('sync: seq values are unique across tables',
    (select count(*) = count(distinct seq) from (
       select seq from public.transactions union all select seq from public.accounts
       union all select seq from public.categories union all select seq from public.exchange_rates) z));
end $$;

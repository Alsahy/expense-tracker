-- 02 | multi-currency: rate lookup, stored base amounts, rounding, 0/2/3-digit
--      currencies, cross-currency transfers, base-currency change, history stability
do $$
declare
  u uuid; d date;
  cash uuid; usd uuid; kwd uuid; jpy uuid; sal uuid; food uuid;
  t public.transactions; t_old public.transactions; t_new public.transactions; t_hist public.transactions;
  tr public.transactions; rate_row public.exchange_rates;
begin
  perform set_config('tap.file', '02_money_fx_currencies', false);
  u := tap.new_user('fx@test');
  perform tap.as_user(u);
  d := public.user_today();
  cash := tap.acc(u, 'كاش'); sal := tap.cat(u, 'salary'); food := tap.cat(u, 'food');

  insert into public.accounts (name, type, currency_code) values ('فيزا دولار', 'card', 'USD') returning id into usd;
  insert into public.accounts (name, type, currency_code) values ('محفظة كويتي', 'wallet', 'KWD') returning id into kwd;

  -- ------------------------------------------------ no rate => refuse (E-09) --
  perform tap.throws('USD income without any rate is refused',
    format($q$select public.create_transaction(jsonb_build_object('kind','income','account_id',%L,'amount_minor',100000,'category_id',%L))$q$, usd, sal),
    'P0002', 'fx_rate_missing');
  perform tap.is('nothing was stored by the refused insert', (select count(*) from public.transactions where account_id = usd), 0::bigint);

  -- ----------------------------------------------- rate lookup (requirement 3.1)
  perform public.upsert_exchange_rate('USD', 'EGP', 50, d - 10);
  perform public.upsert_exchange_rate('USD', 'EGP', 55, d - 2);
  perform tap.is('lookup: nearest EARLIER rate (d-5 -> 50)',  public.get_fx_rate('USD', 'EGP', d - 5), 50::numeric);
  perform tap.is('lookup: on the exact date (d-2 -> 55)',     public.get_fx_rate('USD', 'EGP', d - 2), 55::numeric);
  perform tap.is('lookup: after the last rate (d -> 55)',     public.get_fx_rate('USD', 'EGP', d), 55::numeric);
  perform tap.is('lookup: before the first rate -> none',     public.get_fx_rate('USD', 'EGP', d - 20), null::numeric);
  perform tap.is('lookup: date NULL = latest',                public.get_fx_rate('USD', 'EGP', null), 55::numeric);
  perform tap.is('lookup: inverse pair (EGP->USD at d-5)',    public.get_fx_rate('EGP', 'USD', d - 5), 0.02::numeric);
  perform tap.is('lookup: same currency is 1',                public.get_fx_rate('EGP', 'EGP', d), 1::numeric);

  perform tap.throws('rate must be positive',
    $q$select public.upsert_exchange_rate('USD','EGP',0)$q$, '23514');
  perform tap.throws('rate from = to is refused',
    $q$insert into public.exchange_rates (from_currency, to_currency, rate) values ('USD','USD',1)$q$, '23514');
  perform public.upsert_exchange_rate('USD', 'EGP', 56, d - 2);
  perform tap.is('upsert: same date updates instead of duplicating',
    (select count(*) from public.exchange_rates where user_id = u and effective_date = d - 2), 1::bigint);
  perform tap.is('upsert: new value stored', public.get_fx_rate('USD', 'EGP', d - 2), 56::numeric);
  perform public.upsert_exchange_rate('USD', 'EGP', 55, d - 2);

  -- ------------------------------------- stored base amount (requirement 3.2) --
  t_hist := public.create_transaction(jsonb_build_object('kind', 'income', 'account_id', usd,
              'amount_minor', 100000, 'category_id', sal, 'occurred_on', d - 5));
  perform tap.is('base: uses the rate in force on the transaction date (50)', t_hist.fx_rate_to_base, 50::numeric);
  perform tap.is('base: $1000.00 x 50 = 50000.00 EGP', t_hist.amount_base_minor, 5000000::bigint);

  t_old := public.create_transaction(jsonb_build_object('kind', 'income', 'account_id', usd,
              'amount_minor', 100000, 'category_id', sal));
  perform tap.is('base: today uses latest earlier rate (55)', t_old.amount_base_minor, 5500000::bigint);

  t := public.create_transaction(jsonb_build_object('kind', 'income', 'account_id', usd,
              'amount_minor', 100000, 'category_id', sal, 'fx_rate_to_base', 48.5));
  perform tap.is('base: manual per-transaction rate override (48.5)', t.amount_base_minor, 4850000::bigint);

  -- the rate moves: history must NOT move
  perform public.upsert_exchange_rate('USD', 'EGP', 60, d);
  t_new := public.create_transaction(jsonb_build_object('kind', 'income', 'account_id', usd,
              'amount_minor', 100000, 'category_id', sal));
  perform tap.is('base: new transaction uses the new rate (60)', t_new.amount_base_minor, 6000000::bigint);
  perform tap.is('history: older transaction unchanged after rate change',
    (select amount_base_minor from public.transactions where id = t_old.id), 5500000::bigint);
  perform tap.is('history: dated transaction unchanged after rate change',
    (select amount_base_minor from public.transactions where id = t_hist.id), 5000000::bigint);
  perform tap.is('history: stored rate unchanged', (select fx_rate_to_base from public.transactions where id = t_old.id), 55::numeric);

  -- editing the amount keeps the STORED rate (does not re-look-up today's)
  perform public.update_transaction(t_old.id, '{"amount_minor":200000}'::jsonb);
  perform tap.is('edit amount: base = new amount x stored rate (55)',
    (select amount_base_minor from public.transactions where id = t_old.id), 11000000::bigint);
  perform public.update_transaction(t_old.id, '{"amount_minor":100000}'::jsonb);
  -- editing the rate recomputes the base
  perform public.update_transaction(t_old.id, '{"fx_rate_to_base":52}'::jsonb);
  perform tap.is('edit rate: base recomputed from the new rate',
    (select amount_base_minor from public.transactions where id = t_old.id), 5200000::bigint);
  perform public.update_transaction(t_old.id, '{"fx_rate_to_base":55}'::jsonb);

  perform tap.is('USD balance = 4 x $1000', (select balance_minor from public.account_balances() where account_id = usd), 400000::bigint);

  -- ------------------------------------------------------ rounding (half-up) --
  t := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', usd, 'amount_minor', 1, 'fx_rate_to_base', 50.5));
  perform tap.is('rounding: 0.5 piaster rounds half-up -> 51', t.amount_base_minor, 51::bigint);
  t := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', usd, 'amount_minor', 1, 'fx_rate_to_base', 50.4));
  perform tap.is('rounding: 0.4 piaster rounds down -> 50', t.amount_base_minor, 50::bigint);
  perform tap.is('convert_minor: pure function', public.convert_minor(12345, 3.3333333333, 2, 2), 41150::bigint);

  -- ------------------------------------- currencies with 3 and 0 minor digits --
  perform public.upsert_exchange_rate('KWD', 'EGP', 160, d);
  t := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', kwd, 'amount_minor', 1500));
  perform tap.is('KWD (3 digits): 1.500 KWD x 160 = 240.00 EGP', t.amount_base_minor, 24000::bigint);
  t := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', kwd, 'amount_minor', 1));
  perform tap.is('KWD: 1 fils = 0.16 EGP = 16 piasters', t.amount_base_minor, 16::bigint);

  update public.currencies set is_active = true where code = 'JPY';        -- admin switches JPY on
  insert into public.accounts (name, type, currency_code) values ('ين', 'cash', 'JPY') returning id into jpy;
  perform public.upsert_exchange_rate('JPY', 'EGP', 0.33, d);
  t := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', jpy, 'amount_minor', 1000));
  perform tap.is('JPY (0 digits): 1000 yen x 0.33 = 330.00 EGP', t.amount_base_minor, 33000::bigint);
  update public.currencies set is_active = false where code = 'JPY';
  perform tap.throws('deactivated currency cannot get a new account',
    $q$insert into public.accounts (name, type, currency_code) values ('ين2', 'cash', 'JPY')$q$, '23514', 'currency_inactive');

  -- --------------------------------------------------- cross-currency transfer
  perform tap.throws('cross-currency transfer needs to_amount_minor',
    format($q$select public.create_transaction(jsonb_build_object('kind','transfer','account_id',%L,'to_account_id',%L,'amount_minor',20000))$q$, usd, cash),
    '23514', 'to_amount_required');
  perform tap.throws('same-currency transfer: to_amount must equal amount',
    format($q$select public.create_transaction(jsonb_build_object('kind','transfer','account_id',%L,'to_account_id',%L,'amount_minor',1000,'to_amount_minor',900))$q$,
           cash, tap.acc(u, 'محفظة موبايل')), '23514', 'transfer_amount_mismatch');

  tr := public.create_transaction(jsonb_build_object('kind', 'transfer', 'account_id', usd, 'to_account_id', cash,
          'amount_minor', 20000, 'to_amount_minor', 1000000));
  -- 4 x $1000 income - two 1-cent expenses - the $200 transfer = 400000 - 1 - 1 - 20000
  perform tap.is('USD -> EGP: $200 leaves the USD account', (select balance_minor from public.account_balances() where account_id = usd), 379998::bigint);
  perform tap.is('USD -> EGP: 10,000 EGP enters cash', tap.bal(u, 'كاش'), 1000000::bigint);
  perform tap.is('cross-currency transfer stores the rate used for its source', tr.fx_rate_to_base, 60::numeric);

  -- ----------------------------------------------- base currency change (E-10)
  -- phase 6: the base currency is locked once any transaction exists (it used to be allowed)
  perform tap.throws('base currency cannot change once transactions exist',
    $q$update public.user_settings set base_currency = 'USD'$q$, '23514', 'base_currency_locked');
  perform tap.is('old rows keep the base they were recorded with',
    (select base_currency_code from public.transactions where id = t_old.id), 'EGP'::text);
  perform tap.is('old base amount untouched',
    (select amount_base_minor from public.transactions where id = t_old.id), 5500000::bigint);
  perform tap.throws('a recorded transaction cannot switch its base currency',
    format($q$update public.transactions set base_currency_code = 'EUR' where id = %L$q$, t_old.id), '23514', 'base_currency_immutable');
end $$;

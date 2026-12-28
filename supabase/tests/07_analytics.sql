-- 07 | Analytics: every report function against a ledger whose results are known BY HAND.
--
--  rates : USD->EGP 50 (month A), 55 (month B), 60 (today = latest)
--  month A (two months ago)         month B (last month)              this month (today)
--   +10,000.00 salary  cash          +4,000.00 salary  cash             -60.00 food cash
--   -300.00 food cash                +100.00 USD freelance  usd (=5,500) -80.00 transport cash
--   -20.00 USD groceries usd (=1,000)-150.00 food cash
--   split food 500.00 = 300 cash+200 wallet  -10.00 USD groceries usd (=550)
--                                    transfer cash->visa 1,000 + fee 5.00
--                                    -77.77 "savings" (excluded from totals)
do $$
declare
  u uuid; b uuid; today date; a0 date; b0 date;
  cash uuid; wal uuid; visa uuid; usd uuid;
  food uuid; groc uuid; trans uuid; sal uuid; free uuid; savings uuid; fees uuid;
  r record; n integer; v_days integer; exp_total bigint; bal_total bigint; sp uuid := gen_random_uuid();
  from_d date; to_d date;
begin
  perform set_config('tap.file', '07_analytics', false);
  u := tap.new_user('analytics-a@test'); b := tap.new_user('analytics-b@test');
  perform tap.as_user(u);
  today := public.user_today();
  a0 := (date_trunc('month', today) - interval '2 months')::date;
  b0 := (date_trunc('month', today) - interval '1 month')::date;
  cash := tap.acc(u, 'كاش'); wal := tap.acc(u, 'محفظة موبايل'); visa := tap.acc(u, 'فيزا');
  insert into public.accounts (name, type, currency_code) values ('دولار', 'card', 'USD') returning id into usd;
  food := tap.cat(u, 'food'); groc := tap.cat(u, 'groceries'); trans := tap.cat(u, 'transport');
  sal := tap.cat(u, 'salary'); free := tap.cat(u, 'freelance'); savings := tap.cat(u, 'savings'); fees := tap.cat(u, 'fees');

  perform public.upsert_exchange_rate('USD', 'EGP', 50, a0);
  perform public.upsert_exchange_rate('USD', 'EGP', 55, b0);
  perform public.upsert_exchange_rate('USD', 'EGP', 60, today);

  -- month A
  perform public.create_transaction(jsonb_build_object('kind','income','account_id',cash,'amount_minor',1000000,'category_id',sal,'occurred_on',a0+1));
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',30000,'category_id',food,'occurred_on',a0+2));
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',usd,'amount_minor',2000,'category_id',groc,'occurred_on',a0+3));
  perform count(*) from public.create_split_transaction(sp, 'expense', food, a0+4, 'عزومة',
    jsonb_build_array(jsonb_build_object('account_id',cash,'amount_minor',30000), jsonb_build_object('account_id',wal,'amount_minor',20000)), 50000);
  -- month B
  perform public.create_transaction(jsonb_build_object('kind','income','account_id',cash,'amount_minor',400000,'category_id',sal,'occurred_on',b0+1));
  perform public.create_transaction(jsonb_build_object('kind','income','account_id',usd,'amount_minor',10000,'category_id',free,'occurred_on',b0+1));
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',15000,'category_id',food,'occurred_on',b0+2));
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',usd,'amount_minor',1000,'category_id',groc,'occurred_on',b0+3));
  perform public.create_transaction(jsonb_build_object('kind','transfer','account_id',cash,'to_account_id',visa,'amount_minor',100000,'to_amount_minor',100000,'fee_minor',500,'occurred_on',b0+4));
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',7777,'category_id',savings,'occurred_on',b0+5));
  -- this month
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',6000,'category_id',food,'occurred_on',today));
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',8000,'category_id',trans,'occurred_on',today));
  -- a FUTURE entry and a DELETED entry must never be counted
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',99999,'category_id',food,'occurred_on',today+3));
  perform public.delete_transaction((public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',88888,'category_id',food,'occurred_on',b0+6))).id);

  from_d := a0; to_d := (b0 + interval '1 month - 1 day')::date;

  -- ------------------------------------------------------------- summary ---
  select * into r from public.report_summary(from_d, to_d);
  perform tap.is('summary: ordinary income (base)',  r.income_minor, 1950000::bigint);
  perform tap.is('summary: ordinary expense incl. the transfer fee', r.expense_minor, 250500::bigint);
  perform tap.is('summary: net', r.net_minor, 1699500::bigint);
  perform tap.is('summary: the "savings" outflow is reported apart, not as expense', r.other_out_minor, 7777::bigint);
  perform tap.is('summary: a split payment counts as ONE entry (income 3 + expense 6 incl. fee)', r.entries, 9);
  perform tap.is('summary: days in period', r.days, (to_d - from_d + 1));
  perform tap.is('summary: average daily expense', r.avg_daily_expense_minor, round(250500::numeric / (to_d - from_d + 1))::bigint);
  perform tap.is('summary: currency label = base', r.currency_code, 'EGP'::text);

  -- ---------------------------------------------------------- by category ---
  perform tap.is('category: groceries (USD amounts at the rate of THEIR day: 1,000 + 550)', (select total_minor from public.report_by_category(from_d, to_d) where category_id = groc), 155000::bigint);
  perform tap.is('category: food = 300 + 500 (split, once) + 150', (select total_minor from public.report_by_category(from_d, to_d) where category_id = food), 95000::bigint);
  perform tap.is('category: food entry count counts the split ONCE', (select entries from public.report_by_category(from_d, to_d) where category_id = food), 3);
  perform tap.is('category: transfer fee goes to the fees category', (select total_minor from public.report_by_category(from_d, to_d) where category_id = fees), 500::bigint);
  perform tap.is('category: excluded categories are not listed', (select count(*) from public.report_by_category(from_d, to_d) where category_id = savings), 0::bigint);
  perform tap.is('category: ordered biggest first', (select category_id from public.report_by_category(from_d, to_d) limit 1), groc);
  perform tap.is('category: percentages (groceries)', (select percent from public.report_by_category(from_d, to_d) where category_id = groc), 61.9::numeric);
  perform tap.is('category: percentages (food)', (select percent from public.report_by_category(from_d, to_d) where category_id = food), 37.9::numeric);
  perform tap.ok('category: percentages add up to ~100', (select abs(sum(percent) - 100) <= 0.2 from public.report_by_category(from_d, to_d)));

  -- ---------------------------------------------- single currency, own units ---
  select * into r from public.report_summary(from_d, to_d, null, 'USD');
  perform tap.is('USD only: income in USD cents', r.income_minor, 10000::bigint);
  perform tap.is('USD only: expense in USD cents', r.expense_minor, 3000::bigint);
  perform tap.is('USD only: label', r.currency_code, 'USD'::text);
  perform tap.is('USD only: categories hold USD cents', (select total_minor from public.report_by_category(from_d, to_d, null, 'USD') where category_id = groc), 3000::bigint);
  perform tap.is('USD only: nothing else shows', (select count(*) from public.report_by_category(from_d, to_d, null, 'USD')), 1::bigint);
  perform tap.is('EGP only: the USD rows are out', (select expense_minor from public.report_summary(from_d, to_d, null, 'EGP')), 95500::bigint);

  -- ------------------------------------------------------------- monthly ---
  perform tap.is('monthly: two months', (select count(*) from public.report_monthly(from_d, to_d)), 2::bigint);
  select * into r from public.report_monthly(from_d, to_d) where month = a0;
  perform tap.is('monthly A: income', r.income_minor, 1000000::bigint);
  perform tap.is('monthly A: expense', r.expense_minor, 180000::bigint);
  perform tap.is('monthly A: net', r.net_minor, 820000::bigint);
  select * into r from public.report_monthly(from_d, to_d) where month = b0;
  perform tap.is('monthly B: income (4,000 + 100 USD @55)', r.income_minor, 950000::bigint);
  perform tap.is('monthly B: expense (150 + 10 USD@55 + fee 5)', r.expense_minor, 70500::bigint);
  perform tap.is('monthly B: net', r.net_minor, 879500::bigint);
  perform tap.is('monthly: a month with no data still appears as zeros', (select net_minor from public.report_monthly(a0 - 31, a0 - 1) where month = date_trunc('month', a0 - 1)::date), 0::bigint);

  -- --------------------------------------------------------------- trend ---
  perform tap.is('trend/day: one point per day, gaps = 0', (select count(*) from public.report_trend(from_d, to_d)), (to_d - from_d + 1)::bigint);
  perform tap.is('trend/day: sums equal the summary (expense)', (select sum(expense_minor)::bigint from public.report_trend(from_d, to_d)), 250500::bigint);
  perform tap.is('trend/day: sums equal the summary (income)', (select sum(income_minor)::bigint from public.report_trend(from_d, to_d)), 1950000::bigint);
  perform tap.is('trend/day: the split day', (select expense_minor from public.report_trend(from_d, to_d) where bucket = a0 + 4), 50000::bigint);
  perform tap.is('trend/week: sums equal the summary', (select sum(expense_minor)::bigint from public.report_trend(from_d, to_d, null, null, 'week')), 250500::bigint);
  perform tap.ok('trend/week: buckets start on Saturday', (select bool_and(extract(dow from bucket) = 6) from public.report_trend(from_d, to_d, null, null, 'week')));
  perform tap.is('trend: USD only', (select sum(expense_minor)::bigint from public.report_trend(from_d, to_d, null, 'USD')), 3000::bigint);
  perform tap.throws('trend: bad bucket', format($q$select * from public.report_trend(%L,%L,null,null,'year')$q$, from_d, to_d), '22023');

  -- --------------------------------------------------------- top entries ---
  perform tap.is('top 5 amounts', (select array_agg(amount_minor order by amount_minor desc) from public.report_top_entries(from_d, to_d)), array[100000,55000,50000,30000,15000]::bigint[]);
  perform tap.is('top: the split payment is ONE entry with 2 parts', (select parts from public.report_top_entries(from_d, to_d) where note = 'عزومة'), 2);
  perform tap.is('top: the split entry carries the summed amount', (select amount_minor from public.report_top_entries(from_d, to_d) where note = 'عزومة'), 50000::bigint);
  perform tap.is('top: future / deleted never appear', (select count(*) from public.report_top_entries(from_d, today + 5, null, null, null, false, 'expense', 'amount', 50) where amount_minor in (99999, 88888)), 0::bigint);
  perform tap.is('drill-down: food entries, newest first', (select array_agg(amount_minor order by day desc) from public.report_top_entries(from_d, to_d, null, null, food, false, 'expense', 'date', 50)), array[15000, 50000, 30000]::bigint[]);
  perform tap.is('top income', (select amount_minor from public.report_top_entries(from_d, to_d, null, null, null, false, 'income', 'amount', 1)), 1000000::bigint);
  perform tap.is('top USD: own currency', (select amount_minor from public.report_top_entries(from_d, to_d, null, 'USD', null, false, 'expense', 'amount', 1)), 2000::bigint);
  perform tap.is('top USD: currency label', (select currency_code from public.report_top_entries(from_d, to_d, null, 'USD', null, false, 'expense', 'amount', 1)), 'USD'::text);

  -- ----------------------------------------------------------- by account ---
  perform tap.is('account cash: income', (select income_minor from public.report_by_account(from_d, to_d) where account_id = cash), 1400000::bigint);
  perform tap.is('account cash: expense = 300 + split part 300 + 150 + fee 5', (select expense_minor from public.report_by_account(from_d, to_d) where account_id = cash), 75500::bigint);
  perform tap.is('account wallet: only its split PART (200)', (select expense_minor from public.report_by_account(from_d, to_d) where account_id = wal), 20000::bigint);
  perform tap.is('account usd: income/expense in base', (select array[income_minor, expense_minor] from public.report_by_account(from_d, to_d) where account_id = usd), array[550000, 155000]::bigint[]);
  perform tap.is('account usd: in own currency', (select array[income_minor, expense_minor] from public.report_by_account(from_d, to_d, null, 'USD') where account_id = usd), array[10000, 3000]::bigint[]);
  perform tap.is('account visa: listed with zeros', (select net_minor from public.report_by_account(from_d, to_d) where account_id = visa), 0::bigint);
  perform tap.is('accounts: sum of sources = summary', (select sum(expense_minor)::bigint from public.report_by_account(from_d, to_d)), 250500::bigint);

  -- --------------------------------------------------- account filter ---
  perform tap.is('filter [wallet]: category food = only the wallet part', (select total_minor from public.report_by_category(from_d, to_d, array[wal]) where category_id = food), 20000::bigint);
  perform tap.is('filter [wallet]: ...and it is one entry', (select entries from public.report_by_category(from_d, to_d, array[wal]) where category_id = food), 1);
  perform tap.is('filter [cash, wallet]: split parts add to the full 500 once', (select total_minor from public.report_by_category(from_d, to_d, array[cash, wal]) where category_id = food), 95000::bigint);
  perform tap.is('filter [cash, wallet]: entries still count the split once', (select entries from public.report_by_category(from_d, to_d, array[cash, wal]) where category_id = food), 3);
  perform tap.is('filter [usd]: summary', (select expense_minor from public.report_summary(from_d, to_d, array[usd])), 155000::bigint);
  perform tap.is('filter: empty array = all sources', (select expense_minor from public.report_summary(from_d, to_d, array[]::uuid[])), 250500::bigint);

  -- ------------------------------------------------------------- runway ---
  select * into r from public.report_runway(365);
  v_days := today - (a0 + 2) + 1;
  exp_total := 250500 + 6000 + 8000;
  bal_total := tap.bal(u, 'كاش') + tap.bal(u, 'محفظة موبايل') + tap.bal(u, 'فيزا') + tap.bal(u, 'دولار') * 60 / 100 * 100;
  perform tap.is('runway: window = days since first expense (capped at the window)', r.window_days, v_days);
  perform tap.is('runway: average daily expense', r.avg_daily_expense_minor, round(exp_total::numeric / v_days)::bigint);
  perform tap.is('runway: total = all sources and currencies at the latest rate',
    r.total_base_minor, (tap.bal(u,'كاش') + tap.bal(u,'محفظة موبايل') + tap.bal(u,'فيزا') + tap.bal(u,'دولار') * 60)::bigint);
  perform tap.is('runway: days = total / average', r.runway_days, floor(r.total_base_minor::numeric * v_days / exp_total)::integer);
  perform tap.ok('runway: has expenses', r.has_expenses);
  perform tap.is('runway: no rate missing', r.currencies_missing, 0);
  perform tap.is('runway: the rate date is shown', r.oldest_rate_date, today);

  -- ---------------------------------------------------------- FX effect ---
  select * into r from public.report_fx_effect();
  perform tap.is('fx: only foreign currencies', (select count(*) from public.report_fx_effect()), 1::bigint);
  perform tap.is('fx: net movement 70.00 USD', r.net_minor, 7000::bigint);
  perform tap.is('fx: recorded at the day-of-entry rates', r.recorded_base_minor, 395000::bigint);
  perform tap.is('fx: valued at today''s rate 60', r.current_base_minor, 420000::bigint);
  perform tap.is('fx: gain', r.gain_loss_base_minor, 25000::bigint);

  -- ------------------------------------------------------------- budgets ---
  perform public.set_category_budget(food, 7000);          -- spent this month 6,000 = 85.7% -> near
  perform public.set_category_budget(trans, 5000);         -- spent 8,000 -> over
  perform public.set_category_budget(groc, 100000);        -- spent 0 this month -> ok
  perform tap.is('budget: near', (select status from public.budget_status() where category_id = food), 'near'::text);
  perform tap.is('budget: near percent', (select percent from public.budget_status() where category_id = food), 85.7::numeric);
  perform tap.is('budget: over', (select status from public.budget_status() where category_id = trans), 'over'::text);
  perform tap.is('budget: ok', (select status from public.budget_status() where category_id = groc), 'ok'::text);
  perform tap.is('budget: spent is the ORDINARY expense of the month only (the future row is ignored)', (select spent_minor from public.budget_status() where category_id = food), 6000::bigint);
  perform tap.is('budget: past month looks at that month', (select spent_minor from public.budget_status(b0) where category_id = food), 15000::bigint);
  perform tap.is('budget: most-spent first', (select category_id from public.budget_status() limit 1), trans);
  perform public.set_category_budget(food, 20000, 50);
  perform tap.is('budget: update keeps ONE live row', (select count(*) from public.category_budgets where category_id = food and deleted_at is null), 1::bigint);
  perform tap.is('budget: custom alert threshold', (select alert_pct from public.budget_status() where category_id = food), 50);
  perform tap.is('budget: 30% of 200 with a 50% alert = ok', (select status from public.budget_status() where category_id = food), 'ok'::text);
  perform public.set_category_budget(food, null);
  perform tap.is('budget: removed (soft)', (select count(*) from public.budget_status() where category_id = food), 0::bigint);
  perform public.set_category_budget(food, 9000);
  perform tap.is('budget: can be set again after removal', (select budget_minor from public.budget_status() where category_id = food), 9000::bigint);
  perform tap.throws('budget: income category refused', format($q$select public.set_category_budget(%L, 1000)$q$, sal), '23514', 'budget_category_invalid');
  perform tap.throws('budget: excluded category refused', format($q$select public.set_category_budget(%L, 1000)$q$, savings), '23514', 'budget_category_invalid');
  perform tap.throws('budget: negative refused', format($q$select public.set_category_budget(%L, -5)$q$, food), '23514');

  -- ------------------------------------------------------------ guards ---
  perform tap.throws('range: from > to', format($q$select * from public.report_summary(%L,%L)$q$, today, today - 1), '22023', 'invalid_range');
  perform tap.throws('range: too long', format($q$select * from public.report_summary(%L,%L)$q$, today - 4000, today), '22023', 'invalid_range');
  perform tap.throws('range: nulls', $q$select * from public.report_summary(null, null)$q$, '22023');
  perform tap.is('empty period is zeros, not an error', (select expense_minor from public.report_summary(today - 3000, today - 2900)), 0::bigint);

  -- ---------------------------------------------------- isolation (RLS) ---
  perform tap.as_user(b);
  perform tap.is('B sees nothing of A (summary)', (select expense_minor from public.report_summary(from_d, to_d)), 0::bigint);
  perform tap.is('B sees nothing of A (categories)', (select count(*) from public.report_by_category(from_d, to_d)), 0::bigint);
  perform tap.is('B sees nothing of A (budgets)', (select count(*) from public.budget_status()), 0::bigint);
  perform tap.is('B runway has no expenses', (select has_expenses from public.report_runway()), false);
  perform tap.throws('B cannot budget A''s category', format($q$select public.set_category_budget(%L, 1000)$q$, food), '23514', 'budget_category_invalid');
end $$;

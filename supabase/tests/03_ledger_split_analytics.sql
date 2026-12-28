-- 03 | the full ledger scenario of requirement 9: income on every account type,
--      expense, transfer (+fee), split payment, delete / restore, edit, planned
--      (future) entries, reconcile, and the analytics views fed by all of it.
do $$
declare
  u uuid; d date; cash uuid; wal uuid; visa uuid; food uuid; sal uuid; fees uuid; other_exp uuid;
  typ text; acc uuid; exp1 public.transactions; fee_tr public.transactions; inc public.transactions;
  sp1 public.transactions; sp_id uuid := gen_random_uuid(); n integer; r jsonb; rec public.transactions;
begin
  perform set_config('tap.file', '03_ledger_split_analytics', false);
  u := tap.new_user('ledger@test');
  perform tap.as_user(u);
  d := public.user_today();
  cash := tap.acc(u, 'كاش'); wal := tap.acc(u, 'محفظة موبايل'); visa := tap.acc(u, 'فيزا');
  food := tap.cat(u, 'food'); sal := tap.cat(u, 'salary'); fees := tap.cat(u, 'fees'); other_exp := tap.cat(u, 'other_expense');

  -- ------------------------------------------- income on EVERY account type ---
  foreach typ in array array['cash','wallet','card','bank','prepaid','savings_circle','custody','other'] loop
    insert into public.accounts (name, type, currency_code) values ('type_' || typ, typ, 'EGP') returning id into acc;
    perform public.create_transaction(jsonb_build_object('kind', 'income', 'account_id', acc, 'amount_minor', 5000, 'category_id', sal));
    perform tap.is('income on a "' || typ || '" account', tap.bal(u, 'type_' || typ), 5000::bigint);
  end loop;
  -- put them away so the scenario below is clean
  update public.accounts set is_active = false where name like 'type\_%';
  perform tap.is('archived accounts leave the active list', (select count(*) from public.account_balances()), 3::bigint);

  -- ------------------------------------------------------------ the ledger ---
  update public.accounts set opening_balance_minor = 100000 where id = cash;
  perform tap.is('opening balance counts', tap.bal(u, 'كاش'), 100000::bigint);

  exp1 := public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', cash, 'amount_minor', 25050, 'category_id', food));
  perform tap.is('1 expense: cash',  tap.bal(u, 'كاش'), 74950::bigint);

  perform public.create_transaction(jsonb_build_object('kind', 'transfer', 'account_id', cash, 'to_account_id', wal, 'amount_minor', 20000));
  perform tap.is('2 transfer: cash',   tap.bal(u, 'كاش'), 54950::bigint);
  perform tap.is('2 transfer: wallet', tap.bal(u, 'محفظة موبايل'), 20000::bigint);

  fee_tr := public.create_transaction(jsonb_build_object('kind', 'transfer', 'account_id', cash, 'to_account_id', wal,
              'amount_minor', 10000, 'fee_minor', 500));
  perform tap.is('3 transfer with fee: cash pays amount + fee', tap.bal(u, 'كاش'), 44450::bigint);
  perform tap.is('3 transfer with fee: wallet receives the amount only', tap.bal(u, 'محفظة موبايل'), 30000::bigint);
  perform tap.is('3 transfer with fee: fee converted to base', fee_tr.fee_base_minor, 500::bigint);

  inc := public.create_transaction(jsonb_build_object('kind', 'income', 'account_id', visa, 'amount_minor', 500000, 'category_id', sal));
  perform tap.is('4 income on the card', tap.bal(u, 'فيزا'), 500000::bigint);

  -- 5 split payment: 300.00 cash + 200.00 wallet = 500.00 food
  select count(*) into n from public.create_split_transaction(sp_id, 'expense', food, d, 'عزومة',
    jsonb_build_array(jsonb_build_object('account_id', cash, 'amount_minor', 30000),
                      jsonb_build_object('account_id', wal,  'amount_minor', 20000)), 50000);
  perform tap.is('5 split: two rows created', n, 2);
  perform tap.is('5 split: cash part',   tap.bal(u, 'كاش'), 14450::bigint);
  perform tap.is('5 split: wallet part', tap.bal(u, 'محفظة موبايل'), 10000::bigint);
  perform tap.is('5 split: parts share one group_id', (select count(distinct group_id) from public.transactions where group_id = sp_id), 1::bigint);
  perform tap.is('5 split: group id = the client id', (select count(*) from public.transactions where group_id = sp_id), 2::bigint);

  -- retry of the same split (offline resend) is a no-op
  select count(*) into n from public.create_split_transaction(sp_id, 'expense', food, d, 'عزومة',
    jsonb_build_array(jsonb_build_object('account_id', cash, 'amount_minor', 30000),
                      jsonb_build_object('account_id', wal,  'amount_minor', 20000)), 50000);
  perform tap.is('5 split: retry returns the same 2 rows', n, 2);
  perform tap.is('5 split: retry stored nothing new', (select count(*) from public.transactions where group_id = sp_id), 2::bigint);
  perform tap.is('5 split: balances unchanged by the retry', tap.bal(u, 'كاش'), 14450::bigint);

  -- split validation: all or nothing
  perform tap.throws('split: parts must add up to the total',
    format($q$select * from public.create_split_transaction(gen_random_uuid(),'expense',%L,%L,null,
      jsonb_build_array(jsonb_build_object('account_id',%L,'amount_minor',100), jsonb_build_object('account_id',%L,'amount_minor',100)), 999)$q$,
      food, d, cash, wal), '23514', 'split_total_mismatch');
  perform tap.is('split: the failed split left no rows behind (atomic)', (select count(*) from public.transactions where note is null and group_id is not null), 0::bigint);
  perform tap.throws('split: a single part is not a split',
    format($q$select * from public.create_split_transaction(gen_random_uuid(),'expense',%L,%L,null,
      jsonb_build_array(jsonb_build_object('account_id',%L,'amount_minor',100)))$q$, food, d, cash), '23514', 'split_parts_invalid');
  perform tap.throws('split: cannot split a transfer',
    format($q$select * from public.create_split_transaction(gen_random_uuid(),'transfer',null,%L,null,
      jsonb_build_array(jsonb_build_object('account_id',%L,'amount_minor',100), jsonb_build_object('account_id',%L,'amount_minor',100)))$q$, d, cash, wal),
    '23514', 'split_kind_invalid');
  perform tap.throws('split: one part failing (unknown account) rolls everything back',
    format($q$select * from public.create_split_transaction(gen_random_uuid(),'expense',%L,%L,null,
      jsonb_build_array(jsonb_build_object('account_id',%L,'amount_minor',100), jsonb_build_object('account_id',gen_random_uuid(),'amount_minor',100)))$q$,
      food, d, cash), '23503', 'account_not_found');
  perform tap.is('split: cash untouched after the failures', tap.bal(u, 'كاش'), 14450::bigint);
  perform tap.throws('a split group must share date/category: editing one part alone is refused',
    format($q$select public.update_transaction(%L, '{"occurred_on":"2020-01-01"}'::jsonb)$q$, (select id from public.transactions where group_id = sp_id limit 1)),
    '23514', 'split_group_inconsistent');
  perform tap.is('the group can be edited as a whole', public.update_split_group(sp_id, '{"note":"عزومة العيد"}'::jsonb), 2);

  -- 6 edit an amount
  perform public.update_transaction(exp1.id, '{"amount_minor":30000}'::jsonb);
  perform tap.is('6 edit amount (+49.50 spent): cash', tap.bal(u, 'كاش'), 9500::bigint);

  -- 7 delete the split (whole group)
  perform tap.is('7 delete a split part removes the whole group', public.delete_transaction((select id from public.transactions where group_id = sp_id limit 1)), 2);
  perform tap.is('7 after delete: cash',   tap.bal(u, 'كاش'), 39500::bigint);
  perform tap.is('7 after delete: wallet', tap.bal(u, 'محفظة موبايل'), 30000::bigint);
  perform tap.is('7 soft delete keeps the rows', (select count(*) from public.transactions where group_id = sp_id and deleted_at is not null), 2::bigint);

  -- 8 undo
  perform tap.is('8 restore brings the whole group back', public.restore_transaction((select id from public.transactions where group_id = sp_id limit 1)), 2);
  perform tap.is('8 after restore: cash',   tap.bal(u, 'كاش'), 9500::bigint);
  perform tap.is('8 after restore: wallet', tap.bal(u, 'محفظة موبايل'), 10000::bigint);

  -- 9 delete a single expense
  perform tap.is('9 delete a single row', public.delete_transaction(exp1.id), 1);
  perform tap.is('9 after delete: cash', tap.bal(u, 'كاش'), 39500::bigint);

  -- 10 planned (future) entry does not move the current balance
  perform public.create_transaction(jsonb_build_object('kind', 'expense', 'account_id', cash, 'amount_minor', 7000, 'occurred_on', d + 3));
  perform tap.is('10 planned: current cash balance unchanged', tap.bal(u, 'كاش'), 39500::bigint);
  perform tap.is('10 planned: shown as planned_net', (select planned_net_minor from public.account_balances() where account_id = cash), -7000::bigint);
  perform tap.is('10 planned: counted once its date arrives', (select balance_minor from public.account_balances(d + 3) where account_id = cash), 32500::bigint);
  perform tap.is('10 planned: not part of analytics yet', (select coalesce(sum(expense_base_minor), 0)::bigint from public.v_daily_summary where user_id = u and day = d + 3), 0::bigint);

  -- 11 reconcile
  rec := public.reconcile_account(cash, 40000);
  perform tap.is('11 reconcile up: adjustment is income', rec.kind, 'income'::text);
  perform tap.is('11 reconcile up: amount is the difference', rec.amount_minor, 500::bigint);
  perform tap.is('11 reconcile up: balance matches the real one', tap.bal(u, 'كاش'), 40000::bigint);
  perform tap.is('11 reconcile: nothing to do when it already matches', (public.reconcile_account(cash, 40000)).id, null::uuid);
  rec := public.reconcile_account(cash, 39000);
  perform tap.is('11 reconcile down: adjustment is expense', rec.kind, 'expense'::text);
  perform tap.is('11 reconcile down: balance matches', tap.bal(u, 'كاش'), 39000::bigint);

  -- --------------------------------------------------------------- analytics -
  -- today's ordinary income = 5000.00 salary on the card + 8 x 50.00 incomes made on the 8 account types
  perform tap.is('analytics: day income (adjustments excluded)',
    (select income_base_minor from public.v_daily_summary where user_id = u and day = d), 540000::bigint);
  perform tap.is('analytics: day expense = split 500.00 + transfer fee 5.00 (deleted 300.00 not counted)',
    (select expense_base_minor from public.v_daily_summary where user_id = u and day = d), 50500::bigint);
  perform tap.is('analytics: adjustments reported apart (in)',  (select other_in_base_minor  from public.v_daily_summary where user_id = u and day = d), 500::bigint);
  perform tap.is('analytics: adjustments reported apart (out)', (select other_out_base_minor from public.v_daily_summary where user_id = u and day = d), 1000::bigint);
  perform tap.is('analytics: net = income - expense', (select net_base_minor from public.v_daily_summary where user_id = u and day = d), 489500::bigint);
  perform tap.is('analytics: split counted ONCE (9 incomes + split + fee + 2 adjustments = 13)',
    (select tx_count from public.v_daily_summary where user_id = u and day = d), 13);
  perform tap.is('analytics: plain transfers are not income or expense',
    (select count(*) from public.v_flows where user_id = u and kind not in ('income','expense')), 0::bigint);

  perform tap.is('monthly by category: food = the split (500.00), counted once',
    (select total_base_minor from public.v_monthly_expense_by_category where user_id = u and category_id = food), 50000::bigint);
  perform tap.is('monthly by category: food tx_count = 1 for a 2-part split',
    (select tx_count from public.v_monthly_expense_by_category where user_id = u and category_id = food), 1);
  perform tap.is('monthly by category: transfer fee lands in "رسوم ومصاريف عامة"',
    (select total_base_minor from public.v_monthly_expense_by_category where user_id = u and category_id = fees), 500::bigint);
  perform tap.ok('monthly by category: adjustment category is flagged excluded',
    (select bool_and(excluded) from public.v_monthly_expense_by_category where user_id = u and category_id = tap.cat(u, 'adjust_expense')));
  perform tap.is('weekly summary: same week total expense',
    (select expense_base_minor from public.v_weekly_summary where user_id = u and week_start = date_trunc('week', d)::date), 50500::bigint);
  perform tap.is('weekly summary: ISO week starts on Monday',
    extract(isodow from (select week_start from public.v_weekly_summary where user_id = u limit 1))::int, 1);

  -- delete the split again: analytics follow immediately
  perform public.delete_transaction((select id from public.transactions where group_id = sp_id limit 1));
  perform tap.is('analytics: deleting the split removes it from the report',
    (select expense_base_minor from public.v_daily_summary where user_id = u and day = d), 500::bigint);

  -- recategorise through merge
  perform public.merge_categories(food, other_exp);
  perform tap.ok('merge: source category soft-deleted', (select deleted_at is not null from public.categories where id = food));
  perform tap.is('merge: transactions moved', (select count(*) from public.transactions where category_id = other_exp and user_id = u), 3::bigint);
  perform tap.throws('merge: kinds must match',
    format($q$select public.merge_categories(%L, %L)$q$, other_exp, sal), '23514', 'category_merge_invalid');
end $$;

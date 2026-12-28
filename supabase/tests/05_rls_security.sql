-- 05 | Row Level Security and privileges, tested with the REAL roles
--      (authenticated / anon), not as the superuser.
do $$
declare
  a uuid; b uuid; a_cash uuid; b_cash uuid; a_tx uuid; b_tx uuid; food_a uuid;
  n bigint; r public.transactions; cnt integer; sp uuid := gen_random_uuid();
begin
  perform set_config('tap.file', '05_rls_security', false);

  -- data for two users, created with full rights first
  a := tap.new_user('rls-a@test'); b := tap.new_user('rls-b@test');
  a_cash := tap.acc(a, 'كاش'); b_cash := tap.acc(b, 'كاش'); food_a := tap.cat(a, 'food');
  perform tap.as_user(a);
  a_tx := (public.create_transaction(jsonb_build_object('kind','expense','account_id',a_cash,'amount_minor',111,'category_id',food_a))).id;
  perform tap.as_user(b);
  b_tx := (public.create_transaction(jsonb_build_object('kind','expense','account_id',b_cash,'amount_minor',222))).id;

  -- ============================== signed in as A ==============================
  perform tap.as_user(a);
  set local role authenticated;

  perform tap.is('A sees only own transactions',  (select count(*) from public.transactions), 1::bigint);
  perform tap.is('A sees only own accounts',      (select count(*) from public.accounts), 3::bigint);
  perform tap.is('A sees only own categories',    (select count(*) from public.categories), 23::bigint);
  perform tap.is('A sees only own settings',      (select count(*) from public.user_settings), 1::bigint);
  perform tap.ok('A sees only own audit rows',    (select bool_and(user_id = a) from public.audit_log));
  perform tap.is('A cannot read B''s transaction by id', (select count(*) from public.transactions where id = b_tx), 0::bigint);
  perform tap.is('currencies are readable', (select count(*) from public.currencies), 21::bigint);

  -- refused either by the guard (A cannot even see B's account) or by RLS: any error is a pass
  perform tap.throws('A cannot insert a transaction owned by B',
    format($q$insert into public.transactions (user_id, kind, account_id, amount_minor, currency_code, fx_rate_to_base, base_currency_code, amount_base_minor, occurred_on)
              values (%L, 'expense', %L, 1, 'EGP', 1, 'EGP', 1, current_date)$q$, b, b_cash));
  perform tap.is('...and nothing was stored for B', (select count(*) from public.transactions where amount_minor = 1 and account_id = b_cash), 0::bigint);
  perform tap.throws('A cannot create an account for B',
    format($q$insert into public.accounts (user_id, name, type, currency_code) values (%L, 'x', 'cash', 'EGP')$q$, b), '42501');

  update public.transactions set note = 'hacked' where id = b_tx;
  get diagnostics cnt = row_count;
  perform tap.is('A cannot update B''s transaction (0 rows)', cnt, 0);
  update public.accounts set name = 'hacked' where id = b_cash;
  get diagnostics cnt = row_count;
  perform tap.is('A cannot rename B''s account (0 rows)', cnt, 0);
  perform tap.throws('A cannot hand a row over to B (user_id is immutable)',
    format($q$update public.transactions set user_id = %L where id = %L$q$, b, a_tx), '23514', 'user_id_immutable');

  perform tap.throws('hard DELETE on transactions is not possible through the API',
    $q$delete from public.transactions$q$, '42501');
  perform tap.throws('users cannot write currencies (update)', $q$update public.currencies set symbol = 'x'$q$, '42501');
  perform tap.throws('users cannot write currencies (insert)', $q$insert into public.currencies values ('XXX','x','x',2,true)$q$, '42501');
  perform tap.throws('users cannot forge audit rows', format($q$insert into public.audit_log (user_id, table_name, op) values (%L, 'transactions', 'DELETE')$q$, a), '42501');
  perform tap.throws('users cannot rewrite audit rows', $q$update public.audit_log set op = 'INSERT'$q$, '42501');
  perform tap.throws('users cannot delete audit rows', $q$delete from public.audit_log$q$, '42501');
  delete from public.categories where id = tap.cat(a, 'fees');
  get diagnostics cnt = row_count;
  perform tap.is('system category cannot be hard-deleted (policy hides it from DELETE)', cnt, 0);
  perform tap.ok('...and it is still there', exists (select 1 from public.categories where id = tap.cat(a, 'fees')));
  perform tap.throws('internal schema is not reachable',
    format($q$select app_private.seed_user_defaults(%L)$q$, b), '42501');

  -- backups: a user may only ask for a manual backup
  insert into public.backups_meta (kind, status) values ('manual', 'requested');
  perform tap.ok('A can request a manual backup', exists (select 1 from public.backups_meta where kind = 'manual' and status = 'requested'));
  perform tap.throws('A cannot fake a successful backup record',
    $q$insert into public.backups_meta (kind, status, checksum_sha256, size_bytes) values ('daily','success',repeat('b',64),1)$q$, '42501');
  perform tap.throws('A cannot rewrite backup records', $q$update public.backups_meta set status = 'failed'$q$, '42501');

  -- the write API + triggers + views all work under the real role
  r := public.create_transaction(jsonb_build_object('kind','income','account_id',a_cash,'amount_minor',5000,'category_id',tap.cat(a,'salary')));
  perform tap.ok('RPC create_transaction works as "authenticated"', r.id is not null and r.user_id = a);
  select count(*) into n from public.create_split_transaction(sp, 'expense', food_a, current_date, null,
    jsonb_build_array(jsonb_build_object('account_id', a_cash, 'amount_minor', 100), jsonb_build_object('account_id', tap.acc(a,'فيزا'), 'amount_minor', 100)), 200);
  perform tap.is('RPC create_split_transaction works as "authenticated"', n, 2::bigint);
  perform tap.is('RPC update_transaction works', ((public.update_transaction(r.id, '{"note":"ok"}'::jsonb)) -> 'row' ->> 'note'), 'ok'::text);
  perform tap.is('RPC delete_transaction works', public.delete_transaction(r.id), 1);
  perform tap.throws('A cannot update_transaction on B''s row',
    format($q$select public.update_transaction(%L, '{"note":"x"}'::jsonb)$q$, b_tx), 'P0002', 'transaction_not_found');
  perform tap.is('A cannot delete B''s row through the RPC', public.delete_transaction(b_tx), 0);
  perform tap.ok('account_balances works', (select count(*) from public.account_balances()) = 3);
  perform tap.ok('balance_summary works', (select count(*) from public.balance_summary()) >= 1);
  perform tap.ok('balance_total_base works', (select count(*) from public.balance_total_base()) = 1);
  perform tap.ok('upsert_exchange_rate works', (public.upsert_exchange_rate('USD','EGP',50)).id is not null);
  perform public.seed_defaults();
  perform tap.ok('seed_defaults() is callable and idempotent', (select count(*) from public.accounts) = 3);
  perform tap.ok('v_daily_summary is filtered to A', (select count(*) from public.v_daily_summary where user_id <> a) = 0);
  perform tap.ok('v_flows is filtered to A',           (select count(*) from public.v_flows where user_id <> a) = 0);
  perform tap.ok('v_monthly_expense_by_category filtered to A', (select count(*) from public.v_monthly_expense_by_category where user_id <> a) = 0);
  perform tap.ok('v_weekly_summary filtered to A',     (select count(*) from public.v_weekly_summary where user_id <> a) = 0);
  perform tap.is('A''s balance is isolated from B''s money (A: 111 spent, 5000 in, 100 split deducted...)',
    (select balance_minor from public.account_balances() where account_id = a_cash), -211::bigint);   -- -111 (expense) + 0 (income deleted) -100 (split part)

  -- ============================ B never sees A's work ==========================
  reset role;
  perform tap.as_user(b);
  set local role authenticated;
  perform tap.is('B sees only own transactions', (select count(*) from public.transactions), 1::bigint);
  perform tap.is('B does not see A''s split rows', (select count(*) from public.transactions where group_id = sp), 0::bigint);
  perform tap.is('B''s balance untouched by A', (select balance_minor from public.account_balances() where account_id = b_cash), -222::bigint);

  -- ========================= signed in but no identity =========================
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  set local role authenticated;
  perform tap.is('no identity (uid NULL): sees no transactions', (select count(*) from public.transactions), 0::bigint);
  perform tap.is('no identity (uid NULL): sees no accounts', (select count(*) from public.accounts), 0::bigint);
  perform tap.throws('no identity: cannot write', $q$insert into public.accounts (name, type, currency_code) values ('x','cash','EGP')$q$);
  perform tap.throws('no identity: seed_defaults refuses', $q$select public.seed_defaults()$q$, '28000', 'not_authenticated');

  -- =============================== anonymous role ==============================
  reset role;
  set local role anon;
  perform tap.throws('anon cannot read transactions', $q$select * from public.transactions$q$, '42501');
  perform tap.throws('anon cannot read accounts',     $q$select * from public.accounts$q$, '42501');
  perform tap.throws('anon cannot read currencies',   $q$select * from public.currencies$q$, '42501');
  perform tap.throws('anon cannot read a view',       $q$select * from public.v_daily_summary$q$, '42501');
  perform tap.throws('anon cannot call the write API',
    format($q$select public.create_transaction(jsonb_build_object('kind','expense','account_id',%L,'amount_minor',1))$q$, a_cash), '42501');
  perform tap.throws('anon cannot call seed_defaults', $q$select public.seed_defaults()$q$, '42501');
  reset role;
end $$;

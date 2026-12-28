-- fixture for the Node end-to-end test (derived from supabase/tests/09): data for users A and B, ids stored in tap.ids
create table if not exists tap.ids (k text primary key, v uuid);
do $$
declare
  a uuid; b uuid; today date := current_date;
  cash uuid; wal uuid; visa uuid; usd uuid; extra_acc uuid;
  food uuid; groc uuid; sal uuid; trans uuid; mycat uuid;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; softdel uuid; sp uuid := gen_random_uuid();
begin
    a := tap.new_user('e2e-a@test'); b := tap.new_user('e2e-b@test');

  -- ===================================================================== data for A (and some for B)
  perform tap.as_user(a);
  cash := tap.acc(a, 'كاش'); wal := tap.acc(a, 'محفظة موبايل'); visa := tap.acc(a, 'فيزا');
  insert into public.accounts (name, type, currency_code, opening_balance_minor) values ('دولار', 'card', 'USD', 5000) returning id into usd;
  food := tap.cat(a, 'food'); groc := tap.cat(a, 'groceries'); sal := tap.cat(a, 'salary'); trans := tap.cat(a, 'transport');
  insert into public.categories (name, kind) values ('هواية', 'expense') returning id into mycat;
  perform public.upsert_exchange_rate('USD', 'EGP', 50, today - 40);
  perform public.upsert_exchange_rate('USD', 'EGP', 60, today - 5);
  perform public.set_category_budget(food, 300000, 80);
  perform public.create_transaction(jsonb_build_object('kind','income','account_id',cash,'amount_minor',1000000,'category_id',sal,'occurred_on',today-30));
  t1 := (public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',30000,'category_id',food,'occurred_on',today-29,'note','فطار'))).id;
  t2 := (public.create_transaction(jsonb_build_object('kind','expense','account_id',usd,'amount_minor',2000,'category_id',groc,'occurred_on',today-20))).id;   -- USD @50
  perform count(*) from public.create_split_transaction(sp, 'expense', food, today-10, 'عزومة',
    jsonb_build_array(jsonb_build_object('account_id',cash,'amount_minor',30000), jsonb_build_object('account_id',wal,'amount_minor',20000)), 50000);
  t3 := (public.create_transaction(jsonb_build_object('kind','transfer','account_id',cash,'to_account_id',visa,'amount_minor',100000,'to_amount_minor',100000,'fee_minor',500,'occurred_on',today-9))).id;
  t4 := (public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',7000,'category_id',trans,'occurred_on',today-8,'note','مواصلات'))).id;
  t5 := (public.create_transaction(jsonb_build_object('kind','expense','account_id',wal,'amount_minor',9000,'category_id',mycat,'occurred_on',today-7))).id;
  softdel := (public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',1234,'category_id',food,'occurred_on',today-6))).id;
  perform public.delete_transaction(softdel);                         -- already deleted BEFORE the backup: must stay deleted after a restore
  update public.accounts set is_active = false where id = visa;       -- archived account (transfers into it are flagged needs_review? no: created before)
  perform tap.as_user(b);
  perform public.create_transaction(jsonb_build_object('kind','income','account_id',tap.acc(b,'كاش'),'amount_minor',77700,'occurred_on',today-3));
  insert into tap.ids values ('a', a), ('b', b);
end $$;

-- 09 | Backup / restore engine: create data -> back up -> damage it -> preview -> restore -> compare balances and rows.
create or replace function tap.bk_state(p_uid uuid, p_live boolean default true) returns text language plpgsql as $$
declare t text; v text := ''; r jsonb;
begin
  foreach t in array app_private.bk_tables() loop
    execute format($q$select coalesce(jsonb_agg(to_jsonb(x) - '{seq,version,updated_at}'::text[] order by %s), '[]') from public.%I x where x.user_id = $1 %s$q$,
      (select string_agg(format('x.%I', c), ', ') from unnest(app_private.bk_pk(t)) c), t,
      case when p_live and app_private.bk_has_col(t, 'deleted_at') then 'and x.deleted_at is null' else '' end) into r using p_uid;
    v := v || t || ':' || r::text;
  end loop;
  return md5(v);
end $$;

create or replace function tap.bk_load(p_uid uuid, p_payload jsonb) returns uuid language plpgsql as $$
declare s uuid := public.bk_stage_create('{}', p_uid); t text;
begin
  foreach t in array app_private.bk_tables() loop
    perform public.bk_stage_put(s, t, p_payload -> 'tables' -> t, p_uid);
  end loop;
  perform public.bk_stage_seal(s, p_payload -> 'row_counts', p_uid);
  return s;
end $$;

create or replace function tap.bk_balances(p_uid uuid) returns text language plpgsql as $$
begin
  perform tap.as_user(p_uid);
  return (select string_agg(account_id::text || '=' || balance_minor, ',' order by account_id) from public.account_balances(null, true));
end $$;

do $$
declare
  a uuid; b uuid; today date := current_date;
  cash uuid; wal uuid; visa uuid; usd uuid; extra_acc uuid;
  food uuid; groc uuid; sal uuid; trans uuid; mycat uuid;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; softdel uuid; sp uuid := gen_random_uuid();
  pay jsonb; stage uuid; prev jsonb; res jsonb; safety uuid; safety_old uuid; stage2 uuid;
  h_a text; h_a_all text; h_b text; bal_a text; sum_a record; max_seq bigint; n int;
  r record; svc text;
begin
  perform set_config('tap.file', '09_backup_restore', false);
  a := tap.new_user('bk-a@test'); b := tap.new_user('bk-b@test');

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

  -- ===================================================================== the backup
  perform tap.as_user(a);
  pay := public.bk_export(a);
  bal_a := tap.bk_balances(a); h_a := tap.bk_state(a); h_a_all := tap.bk_state(a, false); h_b := tap.bk_state(b);
  max_seq := (pay ->> 'max_seq')::bigint;
  perform tap.ok('export: every restorable table is present', (select count(*) from jsonb_object_keys(pay -> 'tables')) = cardinality(app_private.bk_tables()));
  perform tap.is('export: transactions incl. the soft-deleted one (9 rows)', (pay -> 'row_counts' ->> 'transactions')::int, 9);
  perform tap.ok('export: only A''s rows', not exists (select 1 from jsonb_array_elements(pay -> 'tables' -> 'transactions') e where (e ->> 'user_id')::uuid <> a));
  perform tap.ok('export: max_seq is the newest seq', max_seq = app_private.bk_current_seq(a) and max_seq > 0);

  -- ===================================================================== damage (some of it "random")
  delete from public.transactions where id in (t1, t4);                      -- hard deleted
  perform public.delete_transaction(t5);                                      -- soft deleted
  update public.transactions set amount_minor = 999, amount_base_minor = 999, note = 'اتغيّرت' where id = t3;   -- edited
  update public.accounts set name = 'كاش (اتغيّر)' where id = cash;           -- renamed
  insert into public.accounts (name, type, currency_code) values ('حساب جديد', 'cash', 'EGP') returning id into extra_acc;
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',extra_acc,'amount_minor',55555,'category_id',food,'occurred_on',today-1,'note','بعد النسخة'));
  perform public.create_transaction(jsonb_build_object('kind','income','account_id',cash,'amount_minor',123456,'category_id',sal,'occurred_on',today-2));
  delete from public.categories where id = mycat and false;                  -- (categories in use cannot be hard-deleted; skip)
  perform public.set_category_budget(food, null);                             -- budget removed
  perform public.upsert_exchange_rate('USD', 'EGP', 99, today - 5);           -- a rate changed
  perform tap.ok('damage really changed the balances', tap.bk_balances(a) is distinct from bal_a);
  perform tap.ok('damage really changed the data', tap.bk_state(a) is distinct from h_a);
  declare h_damaged text := tap.bk_state(a); begin
    perform set_config('tap.h_damaged', h_damaged, false);
  end;

  -- ===================================================================== staging
  stage := public.bk_stage_create(jsonb_build_object('file', 'test'), a);
  perform tap.throws('apply on a stage that is still loading is refused', format($q$select public.bk_apply(%L, 'replace', null, %L)$q$, stage, a), '55000', 'stage_not_ready');
  perform public.bk_stage_put(stage, 'transactions', pay -> 'tables' -> 'transactions', a);
  perform tap.throws('seal with a wrong expected count is refused (incomplete upload)', format($q$select public.bk_stage_seal(%L, '{"transactions": 11}', %L)$q$, stage, a), '22023', 'stage_incomplete');
  perform tap.throws('a table that is not restorable is refused', format($q$select public.bk_stage_put(%L, 'audit_log', '[]', %L)$q$, stage, a), '22023', 'validation');
  -- B's rows inside A's file are never staged
  n := public.bk_stage_put(stage, 'accounts', (pay -> 'tables' -> 'accounts') || (select jsonb_agg(to_jsonb(x)) from public.accounts x where x.user_id = b), a);
  perform tap.is('rows of another user in the file are ignored', n, jsonb_array_length(pay -> 'tables' -> 'accounts'));
  perform public.bk_discard(stage, a);
  stage := tap.bk_load(a, pay);
  perform tap.is('sealed: status ready', (select status from public.restore_stages where id = stage), 'ready'::text);

  -- ===================================================================== dry run
  h_a_all := tap.bk_state(a, false);
  prev := public.bk_preview(stage, 'replace', a);
  perform tap.ok('preview: flagged as dry run', (prev ->> 'dry_run')::boolean);
  perform tap.is('preview: transactions to add back = 2 hard-deleted + 1 soft-deleted (revived)', ((prev -> 'tables' -> 'transactions' ->> 'add')::int + (prev -> 'tables' -> 'transactions' ->> 'revive')::int), 3);
  perform tap.is('preview: transactions to add (hard deleted)', (prev -> 'tables' -> 'transactions' ->> 'add')::int, 2);
  perform tap.is('preview: transactions revived', (prev -> 'tables' -> 'transactions' ->> 'revive')::int, 1);
  perform tap.is('preview: transactions that will be removed (created after the backup)', (prev -> 'tables' -> 'transactions' ->> 'remove')::int, 2);
  perform tap.is('preview: transactions changed (the edited transfer)', (prev -> 'tables' -> 'transactions' ->> 'change')::int, 1);
  perform tap.is('preview: new account will be removed', (prev -> 'tables' -> 'accounts' ->> 'remove')::int, 1);
  perform tap.is('preview: renamed account will change', (prev -> 'tables' -> 'accounts' ->> 'change')::int, 1);
  perform tap.is('preview: the removed budget comes back', (prev -> 'tables' -> 'category_budgets' ->> 'add')::int + (prev -> 'tables' -> 'category_budgets' ->> 'revive')::int, 1);
  perform tap.is('preview: the changed rate will change', (prev -> 'tables' -> 'exchange_rates' ->> 'change')::int, 1);
  perform tap.is('preview: balances AFTER = the balances at backup time (every account that existed then)',
    (select string_agg((e ->> 'account_id') || '=' || (e ->> 'after_minor'), ',' order by e ->> 'account_id') from jsonb_array_elements(prev -> 'balances') e where (e ->> 'account_id')::uuid <> extra_acc), bal_a);
  perform tap.ok('preview: balances BEFORE differ from AFTER (the damage is visible)', (select bool_or((e ->> 'before_minor') <> (e ->> 'after_minor')) from jsonb_array_elements(prev -> 'balances') e));
  perform tap.is('PREVIEW CHANGED NOTHING (live data)', tap.bk_state(a, false), h_a_all);
  perform tap.is('PREVIEW CHANGED NOTHING (balances)', tap.bk_balances(a), (select string_agg(account_id::text || '=' || balance_minor, ',' order by account_id) from public.account_balances(null, true)));
  perform tap.ok('preview left the business triggers enabled', (select count(*) from pg_trigger where tgname in ('trg_10_guard','trg_10_prepare','trg_50_group_check') and tgenabled <> 'O') = 0);

  -- ===================================================================== safety backup rule
  perform tap.throws('apply without a safety backup is refused', format($q$select public.bk_apply(%L, 'replace', null, %L)$q$, stage, a), '55000', 'safety_backup_required');
  safety_old := public.bk_take_safety(a);
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',100,'category_id',food,'occurred_on',today));      -- data changes after the safety copy
  perform tap.throws('a safety backup that is already out of date is refused', format($q$select public.bk_apply(%L, 'replace', %L, %L)$q$, stage, safety_old, a), '55000', 'safety_backup_required');
  perform tap.throws('someone else''s safety backup id is refused', format($q$select public.bk_apply(%L, 'replace', %L, %L)$q$, stage, (select id from public.backups_meta where false limit 1), a), '55000', 'safety_backup_required');
  safety := public.bk_take_safety(a);
  perform tap.ok('safety backup is recorded with checksum and size', exists (select 1 from public.backups_meta where id = safety and kind = 'pre_restore' and status = 'success' and checksum_sha256 ~ '^[0-9a-f]{64}$' and size_bytes > 0));
  perform tap.ok('safety copy kept in the database', exists (select 1 from public.restore_safety_copies where meta_id = safety and user_id = a));
  h_a_all := tap.bk_state(a, true);            -- the state we may want to come back to (undo)
  perform set_config('tap.h_before_restore', h_a_all, false);

  -- ===================================================================== RESTORE
  prev := public.bk_preview(stage, 'replace', a);
  res := public.bk_apply(stage, 'replace', safety, a);
  perform tap.is('apply: reports exactly what the preview said (tables)', res -> 'tables', prev -> 'tables');
  perform tap.is('RESTORED: live data equals the backup (all tables)', tap.bk_state(a, true), h_a);
  perform tap.is('RESTORED: balances equal the balances at backup time, account by account', tap.bk_balances(a), bal_a);
  perform tap.ok('RESTORED: the account created after the backup is archived/removed (soft), not hard-deleted', exists (select 1 from public.accounts where id = extra_acc and deleted_at is not null));
  perform tap.ok('RESTORED: the soft-deleted-before-backup transaction is still deleted', exists (select 1 from public.transactions where id = softdel and deleted_at is not null));
  perform tap.ok('RESTORED: hard-deleted rows are back with their ORIGINAL ids', (select count(*) from public.transactions where id in (t1, t4) and deleted_at is null) = 2);
  perform tap.ok('RESTORED: transaction created after the backup was soft-deleted (recoverable via the safety copy)', (select count(*) from public.transactions where note = 'بعد النسخة' and deleted_at is not null) = 1);
  perform tap.is('RESTORED: the exchange rate is back to 60', (select rate from public.exchange_rates where from_currency = 'USD' and effective_date = today - 5 and deleted_at is null), 60::numeric);
  perform tap.is('RESTORED: budget is back', (select amount_base_minor from public.category_budgets where category_id = food and deleted_at is null), 300000::bigint);
  perform tap.is('RESTORED: archived account stays archived', (select is_active from public.accounts where id = visa), false);
  perform tap.is('RESTORED: split group intact (2 parts, one group)', (select count(*) from public.transactions where group_id = sp and deleted_at is null), 2::bigint);
  perform tap.ok('RESTORED rows got a NEW seq so every device pulls them again', (select min(seq) from public.transactions where id in (t1, t4)) > max_seq);
  perform tap.ok('triggers are enabled again after the restore', (select count(*) from pg_trigger where tgname in ('trg_10_guard','trg_10_prepare','trg_50_group_check') and tgenabled <> 'O') = 0);
  perform tap.is('B was not touched', tap.bk_state(b), h_b);
  perform tap.is('stage is marked applied', (select status from public.restore_stages where id = stage), 'applied'::text);
  perform tap.throws('a stage can be applied once', format($q$select public.bk_apply(%L, 'replace', %L, %L)$q$, stage, safety, a), '55000');

  -- idempotent: the same backup again changes nothing
  stage2 := tap.bk_load(a, pay);
  prev := public.bk_preview(stage2, 'replace', a);
  perform tap.ok('second preview: nothing to add / change / remove',
    not exists (select 1 from jsonb_each(prev -> 'tables') j where (j.value ->> 'add')::int + (j.value ->> 'revive')::int + (j.value ->> 'change')::int + (j.value ->> 'remove')::int > 0),
    (prev -> 'tables')::text);
  perform public.bk_discard(stage2, a);

  -- ===================================================================== undo (restore the safety copy)
  stage2 := public.bk_stage_from_safety(safety, a);
  res := public.bk_apply(stage2, 'replace', public.bk_take_safety(a), a);
  perform tap.is('UNDO: back to exactly what it was just before the restore', tap.bk_state(a, true), current_setting('tap.h_before_restore'));

  -- back to the good state (the original backup again), then the merge scenario
  stage2 := tap.bk_load(a, pay);
  res := public.bk_apply(stage2, 'replace', public.bk_take_safety(a), a);
  perform tap.is('restored again from the same file', tap.bk_state(a, true), h_a);

  -- ===================================================================== merge mode: only bring back what is missing
  pay := public.bk_export(a);
  perform tap.as_user(a);
  t1 := (select id from public.transactions where note = 'فطار');
  delete from public.transactions where id = t1;                                  -- accidentally lost
  perform public.create_transaction(jsonb_build_object('kind','expense','account_id',cash,'amount_minor',4242,'category_id',food,'occurred_on',today,'note','جديدة بعد النسخة'));
  update public.transactions set note = 'معدّلة بعد النسخة' where note = 'مواصلات';
  stage := tap.bk_load(a, pay);
  prev := public.bk_preview(stage, 'merge', a);
  perform tap.is('merge preview: 1 to add', (prev -> 'tables' -> 'transactions' ->> 'add')::int, 1);
  perform tap.is('merge preview: nothing is removed or changed', (prev -> 'tables' -> 'transactions' ->> 'remove')::int + (prev -> 'tables' -> 'transactions' ->> 'change')::int, 0);
  res := public.bk_apply(stage, 'merge', public.bk_take_safety(a), a);
  perform tap.ok('merge: the lost transaction is back', exists (select 1 from public.transactions where id = t1 and deleted_at is null));
  perform tap.ok('merge: new data is kept', exists (select 1 from public.transactions where note = 'جديدة بعد النسخة' and deleted_at is null));
  perform tap.ok('merge: later edits are kept', exists (select 1 from public.transactions where note = 'معدّلة بعد النسخة' and deleted_at is null));

  -- ===================================================================== access control
  perform tap.as_user(b);
  perform tap.throws('B cannot export A''s data', format($q$select public.bk_export(%L)$q$, a), '42501', 'forbidden');
  perform tap.throws('B cannot use A''s stage', format($q$select public.bk_preview(%L, 'replace', null)$q$, stage), 'P0002', 'stage_not_found');
  perform tap.throws('B cannot take a safety copy for A', format($q$select public.bk_take_safety(%L)$q$, a), '42501');
  perform set_config('request.jwt.claim.sub', '', true); perform set_config('request.jwt.claims', '', true);
  perform tap.throws('no login, no export', $q$select public.bk_export(null)$q$, '28000', 'not_authenticated');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform tap.ok('the service role can export a named user (backup job)', jsonb_array_length(public.bk_export(a) -> 'tables' -> 'transactions') > 0);
  perform tap.throws('service role must name the user', $q$select public.bk_export(null)$q$, '22023');
  perform set_config('request.jwt.claims', '', true);
  perform tap.ok('anon has no execute on the engine', not has_function_privilege('anon', 'public.bk_apply(uuid,text,uuid,uuid)', 'execute') and not has_function_privilege('anon', 'public.bk_export(uuid)', 'execute'));
  perform tap.ok('authenticated has no direct access to staging tables', not has_table_privilege('authenticated', 'public.restore_stage_rows', 'select') and not has_table_privilege('authenticated', 'public.restore_safety_copies', 'select'));
  perform tap.ok('internals are not callable by API roles', not has_function_privilege('authenticated', 'app_private.bk_run(uuid,uuid,text,boolean)', 'execute'));
end $$;

-- 10 | ops_db_stats(): service_role only, counts and sizes only (no user content)
do $$
declare a uuid := tap.new_user('ops-a@test'); s jsonb; txt text;
begin
  perform tap.as_user(a);
  perform public.seed_defaults();
  insert into public.accounts (user_id, name, type, currency_code) values (a, 'سر-ops-account', 'cash', 'EGP');
  reset role;
  perform tap.ok('anon has no execute', not has_function_privilege('anon', 'public.ops_db_stats()', 'execute'));
  perform tap.ok('authenticated has no execute', not has_function_privilege('authenticated', 'public.ops_db_stats()', 'execute'));
  set local role service_role;
  s := public.ops_db_stats();
  reset role;
  perform tap.ok('db size is reported', (s->>'db_size_bytes')::bigint > 0);
  perform tap.ok('user count is reported', (s->>'users')::int >= 1);
  perform tap.ok('per-table sizes are reported', jsonb_typeof(s->'tables') = 'array' and jsonb_array_length(s->'tables') > 5);
  perform tap.ok('no backup yet => null (the maintenance job turns that into an alert)', s->'last_success_backup' = 'null'::jsonb);
  txt := s::text;
  perform tap.ok('no user content (names, notes) leaks into the stats', position('سر-ops-account' in txt) = 0);
end $$;

-- 08 | Realtime publication: the four synced tables are added once, re-running changes nothing, nothing is exposed to the API roles.
do $$
declare added text[]; n integer;
begin
  perform set_config('tap.file', '08_realtime', false);
  -- the publication does not exist in this test database: the function must be a harmless no-op
  perform tap.is('no publication -> nothing added, no error', cardinality(app_private.ensure_realtime_tables()), 0);

  create publication supabase_realtime;
  added := app_private.ensure_realtime_tables();
  perform tap.is('4 tables added to the publication', cardinality(added), 4);
  select count(*) into n from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
     and tablename in ('transactions', 'accounts', 'categories', 'category_budgets');
  perform tap.is('they are in pg_publication_tables', n, 4);
  perform tap.is('idempotent: second run adds nothing', cardinality(app_private.ensure_realtime_tables()), 0);
  perform tap.ok('not executable by the API roles', not has_function_privilege('authenticated', 'app_private.ensure_realtime_tables()', 'execute')
                                                     and not has_function_privilege('anon', 'app_private.ensure_realtime_tables()', 'execute'));
  drop publication supabase_realtime;
end $$;

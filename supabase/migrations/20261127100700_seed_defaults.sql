-- =============================================================================
-- 08 | Per-user default data (requirement 8)
--   * settings  : base currency EGP, Africa/Cairo
--   * categories: the 14 default expense + 6 income categories, plus 4 system
--                 categories the app depends on (see below)
--   * accounts  : كاش، محفظة موبايل، فيزا (EGP, balance 0) - only when the user has none
-- Idempotent: safe to call again (seed_defaults()). Runs automatically when a
-- user signs up (trigger on auth.users).
--
-- System categories (is_system = true, not deletable). Four were added to the
-- list you gave because features need them:
--   adjust_expense / adjust_income : "تسوية رصيد" (Reconcile, F-26)
--   debts_in                       : "ديون وسلف (وارد)" (money borrowed / loan repaid to you)
--   fees, debts, savings           : flagged system because other features look them up
-- exclude_from_totals = true for debts, debts_in, savings and the adjustments:
-- they are kept out of ordinary income/expense totals (decisions 3 and 4 of phase 1).
-- =============================================================================

create or replace function app_private.seed_user_defaults(p_user uuid)
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.user_settings (user_id) values (p_user) on conflict (user_id) do nothing;

  insert into public.categories
    (user_id, name, kind, icon, color, sort_order, exclude_from_totals, is_system, system_key)
  select p_user, c.name, c.kind, c.icon, c.color, c.sort_order, c.excl, c.sys, c.skey
  from (values
    -- expense
    ('مواصلات',                'expense', 'bus',            '#2563EB',  10, false, false, 'transport'),
    ('أكل وشرب',               'expense', 'utensils',       '#EA580C',  20, false, false, 'food'),
    ('بقالة وسوبرماركت',       'expense', 'shopping-cart',  '#16A34A',  30, false, false, 'groceries'),
    ('فواتير واشتراكات',       'expense', 'receipt',        '#7C3AED',  40, false, false, 'bills'),
    ('صحة',                    'expense', 'heart-pulse',    '#DC2626',  50, false, false, 'health'),
    ('ملابس وعناية شخصية',     'expense', 'shirt',          '#DB2777',  60, false, false, 'clothing'),
    ('منتجات وأجهزة',          'expense', 'package',        '#0891B2',  70, false, false, 'products'),
    ('تعليم وتطوير',           'expense', 'graduation-cap', '#4F46E5',  80, false, false, 'education'),
    ('ترفيه ورحلات',           'expense', 'plane',          '#0D9488',  90, false, false, 'leisure'),
    ('اجتماعيات',              'expense', 'gift',           '#CA8A04', 100, false, false, 'social'),
    ('رسوم ومصاريف عامة',      'expense', 'landmark',       '#475569', 110, false, true,  'fees'),
    ('ديون وسلف',              'expense', 'hand-coins',     '#B45309', 120, true,  true,  'debts'),
    ('ادخار وطوارئ',           'expense', 'piggy-bank',     '#059669', 130, true,  true,  'savings'),
    ('أخرى',                   'expense', 'circle-ellipsis','#6B7280', 140, false, false, 'other_expense'),
    ('تسوية رصيد',             'expense', 'scale',          '#64748B', 150, true,  true,  'adjust_expense'),
    -- income
    ('راتب',                   'income',  'banknote',       '#16A34A',  10, false, false, 'salary'),
    ('فريلانس/شغل مؤقت',       'income',  'briefcase',      '#2563EB',  20, false, false, 'freelance'),
    ('مساعدة/هدية',            'income',  'gift',           '#DB2777',  30, false, false, 'gift'),
    ('استرداد',                'income',  'undo-2',         '#0891B2',  40, false, false, 'refund'),
    ('بيع حاجة',               'income',  'tag',            '#CA8A04',  50, false, false, 'sale'),
    ('أخرى',                   'income',  'circle-ellipsis','#6B7280',  60, false, false, 'other_income'),
    ('ديون وسلف (وارد)',       'income',  'hand-coins',     '#B45309',  70, true,  true,  'debts_in'),
    ('تسوية رصيد',             'income',  'scale',          '#64748B',  80, true,  true,  'adjust_income')
  ) as c(name, kind, icon, color, sort_order, excl, sys, skey)
  on conflict (user_id, system_key) where system_key is not null do nothing;

  if not exists (select 1 from public.accounts a where a.user_id = p_user) then
    insert into public.accounts (user_id, name, type, currency_code, opening_balance_minor, sort_order, icon, color)
    values
      (p_user, 'كاش',          'cash',   'EGP', 0, 10, 'banknote',   '#16A34A'),
      (p_user, 'محفظة موبايل', 'wallet', 'EGP', 0, 20, 'smartphone', '#DC2626'),
      (p_user, 'فيزا',         'card',   'EGP', 0, 30, 'credit-card','#2563EB');
  end if;
end $$;

-- Callable by the signed-in user (e.g. a user created before this migration).
create or replace function public.seed_defaults()
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  -- always the caller's own id: a user can never seed someone else
  perform app_private.seed_user_defaults(auth.uid());
end $$;

-- app_private.* stays internal: nobody but the owner / definer functions can call it
revoke execute on function app_private.seed_user_defaults(uuid) from public, anon, authenticated;
revoke execute on function public.seed_defaults() from public, anon;
grant  execute on function public.seed_defaults() to authenticated;

-- auto-seed on sign-up
create or replace function app_private.handle_new_user()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  perform app_private.seed_user_defaults(NEW.id);
  return NEW;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app_private.handle_new_user();

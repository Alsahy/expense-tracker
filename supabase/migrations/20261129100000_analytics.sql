-- =============================================================================
-- 11 | Analytics (phase 7)
-- Every number on the Analytics screen is computed HERE; the browser only draws.
--
-- Common filters of every report function
--   p_from / p_to    inclusive dates (max ~10 years)
--   p_accounts       null / empty = all sources, else only these
--   p_currency       null  = everything in the BASE currency (amount_base_minor stored on
--                           each row when it was recorded - never today's rate)
--                    'USD' = only that currency's rows, in THEIR OWN currency (amount_minor)
-- Ordinary income/expense = categories NOT flagged exclude_from_totals (loans, savings,
-- balance adjustments). A split payment is ONE entry (entry_id = group_id): counted once
-- (sum of its parts) in the category analysis, while the source analysis counts each part on
-- its own source. Future-dated rows are never included (v_flows).
-- =============================================================================

-- ---------------------------------------------------------------- budgets ---
create table public.category_budgets (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users (id) on delete cascade,
  category_id        uuid not null,
  amount_base_minor  bigint not null check (amount_base_minor > 0),
  alert_pct          smallint not null default 80 check (alert_pct between 1 and 100),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  seq                bigint not null default nextval('public.sync_seq'),
  version            integer not null default 1,
  constraint category_budgets_category_fk foreign key (category_id, user_id) references public.categories (id, user_id)
);
create unique index category_budgets_one_live on public.category_budgets (user_id, category_id) where deleted_at is null;

create trigger trg_00_immutable before update on public.category_budgets for each row execute function app_private.user_id_immutable();
create trigger trg_90_touch     before insert or update on public.category_budgets for each row execute function app_private.touch_row();
create trigger trg_95_audit     after insert or update or delete on public.category_budgets for each row execute function app_private.audit_row();

alter table public.category_budgets enable row level security;
create policy category_budgets_select on public.category_budgets for select to authenticated using (user_id = (select auth.uid()));
create policy category_budgets_insert on public.category_budgets for insert to authenticated with check (user_id = (select auth.uid()));
create policy category_budgets_update on public.category_budgets for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update on public.category_budgets to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.category_budgets;
  end if;
end $$;

-- set (p_amount > 0) or remove (null / 0) the monthly budget of an expense category
create or replace function public.set_category_budget(p_category_id uuid, p_amount_base_minor bigint, p_alert_pct integer default 80)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); n integer;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.categories c where c.id = p_category_id and c.user_id = v_uid and c.deleted_at is null
                 and c.kind = 'expense' and not c.exclude_from_totals) then
    raise exception 'budget_category_invalid: only ordinary expense categories can have a budget' using errcode = '23514';
  end if;
  if p_amount_base_minor is null or p_amount_base_minor = 0 then
    update public.category_budgets set deleted_at = now() where user_id = v_uid and category_id = p_category_id and deleted_at is null;
    return;
  end if;
  if p_amount_base_minor < 0 or p_amount_base_minor > 9007199254740991 then
    raise exception 'amount_invalid: budget out of range' using errcode = '23514';
  end if;
  update public.category_budgets set amount_base_minor = p_amount_base_minor, alert_pct = p_alert_pct
   where user_id = v_uid and category_id = p_category_id and deleted_at is null;
  get diagnostics n = row_count;
  if n = 0 then
    insert into public.category_budgets (category_id, amount_base_minor, alert_pct) values (p_category_id, p_amount_base_minor, p_alert_pct);
  end if;
end $$;
revoke execute on function public.set_category_budget(uuid, bigint, integer) from public, anon;
grant  execute on function public.set_category_budget(uuid, bigint, integer) to authenticated;

-- ------------------------------------------------------------ range guard ---
create or replace function public.rpt_check_range(p_from date, p_to date)
returns void language plpgsql immutable as $$
begin
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 3660 then
    raise exception 'invalid_range: from must be <= to and at most 10 years' using errcode = '22023';
  end if;
end $$;

-- week bucket = Saturday-based (Egypt)
create or replace function public.rpt_week_start(d date) returns date language sql immutable as
$$ select d - ((extract(dow from d)::int + 1) % 7) $$;

-- ------------------------------------------------------- filtered flows ---
create or replace function public.rpt_flows(p_from date, p_to date, p_accounts uuid[] default null, p_currency text default null)
returns table (tx_id uuid, entry_id uuid, day date, kind text, category_id uuid, account_id uuid,
               currency_code text, amount bigint, excluded boolean)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  perform public.rpt_check_range(p_from, p_to);
  return query
    select f.tx_id, f.entry_id, f.day, f.kind, f.category_id, f.account_id, f.currency_code,
           case when p_currency is null then f.amount_base_minor else f.amount_minor end, f.excluded
    from public.v_flows f
    where f.user_id = auth.uid()
      and f.day between p_from and p_to
      and (p_accounts is null or cardinality(p_accounts) = 0 or f.account_id = any (p_accounts))
      and (p_currency is null or f.currency_code = p_currency);
end $$;

-- ---------------------------------------------------------------- summary ---
create or replace function public.report_summary(p_from date, p_to date, p_accounts uuid[] default null, p_currency text default null)
returns table (income_minor bigint, expense_minor bigint, net_minor bigint, other_in_minor bigint, other_out_minor bigint,
               entries integer, days integer, avg_daily_expense_minor bigint, currency_code text)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_today date := public.user_today(); v_days integer;
begin
  perform public.rpt_check_range(p_from, p_to);
  v_days := greatest(1, least(p_to, v_today) - p_from + 1);
  return query
    select coalesce(sum(f.amount) filter (where f.kind = 'income'  and not f.excluded), 0)::bigint,
           coalesce(sum(f.amount) filter (where f.kind = 'expense' and not f.excluded), 0)::bigint,
           (coalesce(sum(f.amount) filter (where f.kind = 'income'  and not f.excluded), 0)
          - coalesce(sum(f.amount) filter (where f.kind = 'expense' and not f.excluded), 0))::bigint,
           coalesce(sum(f.amount) filter (where f.kind = 'income'  and f.excluded), 0)::bigint,
           coalesce(sum(f.amount) filter (where f.kind = 'expense' and f.excluded), 0)::bigint,
           count(distinct f.entry_id) filter (where not f.excluded)::integer,
           v_days,
           round(coalesce(sum(f.amount) filter (where f.kind = 'expense' and not f.excluded), 0)::numeric / v_days)::bigint,
           coalesce(p_currency, public.user_base_currency())
    from public.rpt_flows(p_from, p_to, p_accounts, p_currency) f;
end $$;

-- ------------------------------------------------------------ by category ---
create or replace function public.report_by_category(p_from date, p_to date, p_accounts uuid[] default null, p_currency text default null)
returns table (category_id uuid, name text, icon text, color text, total_minor bigint, entries integer, percent numeric)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  perform public.rpt_check_range(p_from, p_to);
  return query
    with agg as (
      select f.category_id as cid, sum(f.amount)::bigint as tot, count(distinct f.entry_id)::integer as n
      from public.rpt_flows(p_from, p_to, p_accounts, p_currency) f
      where f.kind = 'expense' and not f.excluded
      group by f.category_id
    )
    select a.cid, coalesce(c.name, 'بدون فئة'), c.icon, c.color, a.tot, a.n,
           case when sum(a.tot) over () = 0 then 0 else round(100.0 * a.tot / sum(a.tot) over (), 1) end
    from agg a left join public.categories c on c.id = a.cid and c.user_id = auth.uid()
    order by a.tot desc, 2;
end $$;

-- ------------------------------------------------------------------ trend ---
create or replace function public.report_trend(p_from date, p_to date, p_accounts uuid[] default null, p_currency text default null, p_bucket text default 'day')
returns table (bucket date, income_minor bigint, expense_minor bigint)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  perform public.rpt_check_range(p_from, p_to);
  if p_bucket not in ('day', 'week') then raise exception 'invalid_range: bucket must be day or week' using errcode = '22023'; end if;
  return query
    with series as (
      select generate_series(case when p_bucket = 'week' then public.rpt_week_start(p_from) else p_from end, p_to,
                             case when p_bucket = 'week' then interval '7 days' else interval '1 day' end)::date as b
    ), agg as (
      select case when p_bucket = 'week' then public.rpt_week_start(f.day) else f.day end as b,
             sum(f.amount) filter (where f.kind = 'income')  as inc,
             sum(f.amount) filter (where f.kind = 'expense') as exp
      from public.rpt_flows(p_from, p_to, p_accounts, p_currency) f
      where not f.excluded group by 1
    )
    select s.b, coalesce(a.inc, 0)::bigint, coalesce(a.exp, 0)::bigint
    from series s left join agg a on a.b = s.b order by s.b;
end $$;

-- ---------------------------------------------------------------- monthly ---
create or replace function public.report_monthly(p_from date, p_to date, p_accounts uuid[] default null, p_currency text default null)
returns table (month date, income_minor bigint, expense_minor bigint, net_minor bigint)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  perform public.rpt_check_range(p_from, p_to);
  return query
    with series as (select generate_series(date_trunc('month', p_from), p_to, interval '1 month')::date as m),
    agg as (
      select date_trunc('month', f.day)::date as m,
             sum(f.amount) filter (where f.kind = 'income')  as inc,
             sum(f.amount) filter (where f.kind = 'expense') as exp
      from public.rpt_flows(p_from, p_to, p_accounts, p_currency) f
      where not f.excluded group by 1
    )
    select s.m, coalesce(a.inc, 0)::bigint, coalesce(a.exp, 0)::bigint, (coalesce(a.inc, 0) - coalesce(a.exp, 0))::bigint
    from series s left join agg a on a.m = s.m order by s.m;
end $$;

-- ------------------------------------------------------------- by account ---
-- each PART of a split payment counts on its own source
create or replace function public.report_by_account(p_from date, p_to date, p_accounts uuid[] default null, p_currency text default null)
returns table (account_id uuid, name text, type text, account_currency text, income_minor bigint, expense_minor bigint, net_minor bigint, entries integer)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  perform public.rpt_check_range(p_from, p_to);
  return query
    select a.id, a.name, a.type, a.currency_code,
           coalesce(sum(f.amount) filter (where f.kind = 'income'  and not f.excluded), 0)::bigint,
           coalesce(sum(f.amount) filter (where f.kind = 'expense' and not f.excluded), 0)::bigint,
           (coalesce(sum(f.amount) filter (where f.kind = 'income'  and not f.excluded), 0)
          - coalesce(sum(f.amount) filter (where f.kind = 'expense' and not f.excluded), 0))::bigint,
           count(f.tx_id) filter (where not f.excluded)::integer
    from public.accounts a
    left join public.rpt_flows(p_from, p_to, p_accounts, p_currency) f on f.account_id = a.id
    where a.user_id = auth.uid() and a.deleted_at is null
      and (p_accounts is null or cardinality(p_accounts) = 0 or a.id = any (p_accounts))
      and (p_currency is null or a.currency_code = p_currency)
    group by a.id, a.name, a.type, a.currency_code, a.sort_order, a.is_active
    having a.is_active or count(f.tx_id) > 0
    order by a.sort_order, a.name;
end $$;

-- ---------------------------------------------------- top / drill-down ---
-- entries (a split payment = ONE entry with the sum of its parts)
create or replace function public.report_top_entries(
  p_from date, p_to date, p_accounts uuid[] default null, p_currency text default null,
  p_category uuid default null, p_uncategorized boolean default false,
  p_kind text default 'expense', p_sort text default 'amount', p_limit integer default 5)
returns table (entry_id uuid, tx_id uuid, day date, category_id uuid, category_name text, note text, amount_minor bigint, parts integer, currency_code text)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
  perform public.rpt_check_range(p_from, p_to);
  if p_kind not in ('income', 'expense') then raise exception 'invalid_range: kind' using errcode = '22023'; end if;
  return query
    with g as (
      select f.entry_id as eid, min(f.day) as d, (array_agg(f.category_id))[1] as cid,
             (array_agg(f.tx_id order by f.amount desc, f.tx_id))[1] as rep,
             sum(f.amount)::bigint as tot, count(*)::integer as n,
             case when count(distinct f.currency_code) = 1 then min(f.currency_code) else public.user_base_currency() end as ccy
      from public.rpt_flows(p_from, p_to, p_accounts, p_currency) f
      where f.kind = p_kind and not f.excluded
        and (p_category is null or f.category_id = p_category)
        and (not p_uncategorized or f.category_id is null)
      group by f.entry_id
    )
    select g.eid, g.rep, g.d, g.cid, coalesce(c.name, 'بدون فئة'), t.note, g.tot, g.n,
           case when p_currency is null then public.user_base_currency() else g.ccy end
    from g
    join public.transactions t on t.id = g.rep
    left join public.categories c on c.id = g.cid and c.user_id = auth.uid()
    order by case when p_sort = 'date' then null else g.tot end desc nulls last, g.d desc, g.eid
    limit greatest(1, least(coalesce(p_limit, 5), 500));
end $$;

-- ----------------------------------------------------------------- runway ---
-- "how many days will my money last": total balance of ALL sources and currencies in the base
-- currency (latest rates) / average daily ordinary expense of the last N days (base amounts).
-- A user with less history than N days is averaged over the days since the first expense.
create or replace function public.report_runway(p_window_days integer default 30)
returns table (base_currency text, total_base_minor bigint, avg_daily_expense_minor bigint, window_days integer,
               runway_days integer, currencies_missing integer, oldest_rate_date date, has_expenses boolean)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_today date := public.user_today(); v_n integer := greatest(1, least(coalesce(p_window_days, 30), 365));
        v_first date; v_days integer; v_exp bigint; v_tot bigint; v_miss integer; v_old date;
begin
  select min(f.day) into v_first from public.v_flows f
   where f.user_id = auth.uid() and f.kind = 'expense' and not f.excluded and f.day <= v_today;
  v_days := case when v_first is null then v_n else greatest(1, least(v_n, v_today - v_first + 1)) end;
  select coalesce(sum(f.amount_base_minor), 0) into v_exp from public.v_flows f
   where f.user_id = auth.uid() and f.kind = 'expense' and not f.excluded and f.day > v_today - v_days and f.day <= v_today;
  select t.total_base_minor, t.currencies_missing, t.oldest_rate_date into v_tot, v_miss, v_old from public.balance_total_base() t;
  return query select public.user_base_currency(), v_tot, round(v_exp::numeric / v_days)::bigint, v_days,
    case when v_exp > 0 and v_tot > 0 then floor(v_tot::numeric * v_days / v_exp)::integer end,
    v_miss, v_old, (v_first is not null);
end $$;

-- ------------------------------------------------------- FX gain / loss ---
-- Foreign-currency MOVEMENTS (income/expense/transfers, not the opening balance) valued
-- at the base amounts recorded on each transaction, versus the same net movement valued at the
-- latest rate. gain = now - recorded. A currency without a rate is flagged, never guessed.
create or replace function public.report_fx_effect()
returns table (currency_code text, net_minor bigint, recorded_base_minor bigint, current_base_minor bigint,
               gain_loss_base_minor bigint, rate_to_base numeric, rate_date date, rate_missing boolean)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_today date := public.user_today(); v_base text := public.user_base_currency();
begin
  return query
    with mv as (
      select a.currency_code as ccy,
             case t.kind when 'income' then t.amount_minor when 'expense' then -t.amount_minor else -(t.amount_minor + t.fee_minor) end as amt,
             case t.kind when 'income' then t.amount_base_minor when 'expense' then -t.amount_base_minor else -(t.amount_base_minor + t.fee_base_minor) end as base
      from public.transactions t join public.accounts a on a.id = t.account_id and a.user_id = t.user_id
      where t.user_id = auth.uid() and t.deleted_at is null and t.occurred_on <= v_today
      union all
      select a.currency_code, t.to_amount_minor, t.amount_base_minor
      from public.transactions t join public.accounts a on a.id = t.to_account_id and a.user_id = t.user_id
      where t.user_id = auth.uid() and t.deleted_at is null and t.occurred_on <= v_today and t.kind = 'transfer'
    ), per as (
      select m.ccy, sum(m.amt)::bigint as net, sum(m.base)::bigint as rec from mv m where m.ccy <> v_base group by m.ccy
    )
    select p.ccy, p.net, p.rec,
           case when r.rate is null then null else public.convert_minor(p.net, r.rate, cf.minor_unit_digits, cb.minor_unit_digits) end,
           case when r.rate is null then null else public.convert_minor(p.net, r.rate, cf.minor_unit_digits, cb.minor_unit_digits) - p.rec end,
           r.rate, r.effective_date, (r.rate is null)
    from per p
    join public.currencies cf on cf.code = p.ccy
    join public.currencies cb on cb.code = v_base
    left join lateral public.get_fx_rate_info(p.ccy, v_base, null) r on true
    order by p.ccy;
end $$;

-- ---------------------------------------------------------------- budgets ---
create or replace function public.budget_status(p_month date default null)
returns table (category_id uuid, name text, icon text, color text, budget_minor bigint, spent_minor bigint,
               percent numeric, alert_pct integer, status text)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_start date := date_trunc('month', coalesce(p_month, public.user_today()))::date;
begin
  return query
    with spent as (
      select f.category_id as cid, sum(f.amount)::bigint as s
      from public.rpt_flows(v_start, (v_start + interval '1 month - 1 day')::date, null, null) f
      where f.kind = 'expense' and not f.excluded group by f.category_id
    )
    select b.category_id, c.name, c.icon, c.color, b.amount_base_minor, coalesce(s.s, 0)::bigint,
           round(100.0 * coalesce(s.s, 0) / b.amount_base_minor, 1), b.alert_pct::integer,
           case when coalesce(s.s, 0) > b.amount_base_minor then 'over'
                when coalesce(s.s, 0) * 100 >= b.amount_base_minor * b.alert_pct then 'near'
                else 'ok' end
    from public.category_budgets b
    join public.categories c on c.id = b.category_id and c.user_id = b.user_id
    left join spent s on s.cid = b.category_id
    where b.user_id = auth.uid() and b.deleted_at is null and c.deleted_at is null
    order by 6 desc, c.name;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'rpt_check_range(date,date)', 'rpt_week_start(date)', 'rpt_flows(date,date,uuid[],text)', 'report_summary(date,date,uuid[],text)', 'report_by_category(date,date,uuid[],text)',
    'report_trend(date,date,uuid[],text,text)', 'report_monthly(date,date,uuid[],text)', 'report_by_account(date,date,uuid[],text)',
    'report_top_entries(date,date,uuid[],text,uuid,boolean,text,text,integer)', 'report_runway(integer)', 'report_fx_effect()', 'budget_status(date)']
  loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

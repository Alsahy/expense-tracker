-- =============================================================================
-- 05 | Balances overview + analytics views
-- All views are security_invoker => RLS of the calling user applies.
-- Historical reports use the amount_base_minor stored on each row (req. 3.2),
-- never today's exchange rate.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Totals per currency + converted to the base currency with the LATEST known rate.
-- A currency with no rate is reported with rate_missing = true (shown separately
-- in the UI, never silently dropped or guessed - US-07).
-- -----------------------------------------------------------------------------
create or replace function public.balance_summary(p_as_of date default null)
returns table (
  currency_code       text,
  accounts_count      integer,
  balance_minor       bigint,
  rate_to_base        numeric,
  rate_date           date,
  balance_base_minor  bigint,
  rate_missing        boolean,
  is_base             boolean
)
language sql stable security invoker
set search_path = public, pg_temp
as $$
  with b as (select * from public.account_balances(p_as_of)),
  per as (
    select b.currency_code as ccy, count(*)::integer as n, sum(b.balance_minor)::bigint as bal
    from b group by b.currency_code
  ),
  base as (select public.user_base_currency() as ccy)
  select p.ccy, p.n, p.bal, r.rate, r.effective_date,
         case when r.rate is null then null
              else public.convert_minor(p.bal, r.rate, cf.minor_unit_digits, cb.minor_unit_digits) end,
         (r.rate is null),
         (p.ccy = base.ccy)
  from per p
  cross join base
  join public.currencies cf on cf.code = p.ccy
  join public.currencies cb on cb.code = base.ccy
  left join lateral public.get_fx_rate_info(p.ccy, base.ccy, null) r on true
  order by (p.ccy = base.ccy) desc, p.ccy
$$;

-- One-row grand total in the base currency.
create or replace function public.balance_total_base(p_as_of date default null)
returns table (
  base_currency        text,
  total_base_minor     bigint,
  currencies_missing   integer,
  oldest_rate_date     date
)
language sql stable security invoker
set search_path = public, pg_temp
as $$
  select public.user_base_currency(),
         coalesce(sum(s.balance_base_minor), 0)::bigint,
         count(*) filter (where s.rate_missing)::integer,
         min(s.rate_date) filter (where not s.is_base)
  from public.balance_summary(p_as_of) s
$$;

-- -----------------------------------------------------------------------------
-- v_flows: every income/expense that already "happened" (soft-deleted and
-- future-dated rows are excluded; transfers are NOT flows). A transfer fee is
-- emitted as an expense in the system 'fees' category (US-05). Split payments
-- keep one row per part; entry_id (= group_id or id) lets reports count a split
-- payment once. excluded = category flagged exclude_from_totals (loans, savings,
-- balance adjustments): kept out of ordinary income/expense, reported apart.
-- -----------------------------------------------------------------------------
create or replace view public.v_flows with (security_invoker = true) as
select t.user_id,
       t.id                          as tx_id,
       coalesce(t.group_id, t.id)    as entry_id,
       t.occurred_on                 as day,
       t.kind,
       t.category_id,
       t.account_id,
       t.currency_code,
       t.amount_minor,
       t.base_currency_code,
       t.amount_base_minor,
       coalesce(c.exclude_from_totals, false) as excluded
from public.transactions t
left join public.categories c on c.id = t.category_id and c.user_id = t.user_id
where t.deleted_at is null
  and t.kind in ('income', 'expense')
  and t.occurred_on <= (select public.user_today())
union all
select t.user_id, t.id, t.id, t.occurred_on, 'expense', f.id, t.account_id,
       t.currency_code, t.fee_minor, t.base_currency_code, t.fee_base_minor,
       coalesce(f.exclude_from_totals, false)
from public.transactions t
left join public.categories f on f.user_id = t.user_id and f.system_key = 'fees'
where t.deleted_at is null
  and t.kind = 'transfer' and t.fee_minor > 0
  and t.occurred_on <= (select public.user_today());

-- Monthly expenses per category (base currency)
create or replace view public.v_monthly_expense_by_category with (security_invoker = true) as
select f.user_id,
       date_trunc('month', f.day)::date             as month,
       f.category_id,
       coalesce(c.name, 'بدون فئة')                  as category_name,
       f.excluded,
       f.base_currency_code,
       count(distinct f.entry_id)::integer           as tx_count,
       sum(f.amount_base_minor)::bigint              as total_base_minor
from public.v_flows f
left join public.categories c on c.id = f.category_id and c.user_id = f.user_id
where f.kind = 'expense'
group by f.user_id, date_trunc('month', f.day), f.category_id, c.name, f.excluded, f.base_currency_code;

-- Daily summary (base currency)
create or replace view public.v_daily_summary with (security_invoker = true) as
select f.user_id,
       f.day,
       f.base_currency_code,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'income'  and not f.excluded), 0)::bigint as income_base_minor,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'expense' and not f.excluded), 0)::bigint as expense_base_minor,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'income'  and f.excluded), 0)::bigint     as other_in_base_minor,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'expense' and f.excluded), 0)::bigint     as other_out_base_minor,
       (coalesce(sum(f.amount_base_minor) filter (where f.kind = 'income'  and not f.excluded), 0)
      - coalesce(sum(f.amount_base_minor) filter (where f.kind = 'expense' and not f.excluded), 0))::bigint as net_base_minor,
       count(distinct f.entry_id)::integer as tx_count
from public.v_flows f
group by f.user_id, f.day, f.base_currency_code;

-- Weekly summary (ISO weeks, starting Monday)
create or replace view public.v_weekly_summary with (security_invoker = true) as
select f.user_id,
       date_trunc('week', f.day)::date as week_start,
       f.base_currency_code,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'income'  and not f.excluded), 0)::bigint as income_base_minor,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'expense' and not f.excluded), 0)::bigint as expense_base_minor,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'income'  and f.excluded), 0)::bigint     as other_in_base_minor,
       coalesce(sum(f.amount_base_minor) filter (where f.kind = 'expense' and f.excluded), 0)::bigint     as other_out_base_minor,
       (coalesce(sum(f.amount_base_minor) filter (where f.kind = 'income'  and not f.excluded), 0)
      - coalesce(sum(f.amount_base_minor) filter (where f.kind = 'expense' and not f.excluded), 0))::bigint as net_base_minor,
       count(distinct f.entry_id)::integer as tx_count
from public.v_flows f
group by f.user_id, date_trunc('week', f.day), f.base_currency_code;

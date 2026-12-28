-- =============================================================================
-- 03 | Helper functions: user context, money conversion, FX lookup, balances
-- =============================================================================

-- "Today" in the user's own time zone (default Africa/Cairo). Future-dated
-- transactions (occurred_on > today) are "planned": they do not affect current
-- balances or analytics until their date arrives.
create or replace function public.user_today(p_user uuid default auth.uid())
returns date
language sql stable security invoker
set search_path = public, pg_temp
as $$
  select (now() at time zone coalesce(
            (select s.timezone from public.user_settings s where s.user_id = p_user),
            'Africa/Cairo'))::date
$$;

create or replace function public.user_base_currency(p_user uuid default auth.uid())
returns text
language sql stable security invoker
set search_path = public, pg_temp
as $$
  select coalesce((select s.base_currency from public.user_settings s where s.user_id = p_user), 'EGP')
$$;

-- Convert a minor-unit amount between currencies with ONE rounding step
-- (half-up on the target minor unit). Multiply first, divide once: no drift.
--   p_rate = target major units per 1 source major unit
create or replace function public.convert_minor(
  p_amount bigint, p_rate numeric, p_from_digits integer, p_to_digits integer)
returns bigint
language sql immutable parallel safe
as $$
  select round(p_amount::numeric * p_rate * power(10::numeric, p_to_digits)
               / power(10::numeric, p_from_digits))::bigint
$$;

-- -----------------------------------------------------------------------------
-- Requirement 3.1: the rate in force on a date = the nearest rate on or before
-- that date (direct pair preferred, inverse pair as fallback). p_date NULL =
-- latest known rate. Returns zero rows when no rate exists.
-- -----------------------------------------------------------------------------
create or replace function public.get_fx_rate_info(
  p_from text, p_to text, p_date date default null, p_user uuid default auth.uid())
returns table (rate numeric, effective_date date, is_inverse boolean)
language sql stable security invoker
set search_path = public, pg_temp
as $$
  select x.rate, x.effective_date, x.is_inverse
  from (
    select 1::numeric as rate, coalesce(p_date, current_date) as effective_date, false as is_inverse
    where p_from = p_to
    union all
    select r.rate::numeric, r.effective_date, false
    from public.exchange_rates r
    where r.user_id = p_user and r.deleted_at is null
      and r.from_currency = p_from and r.to_currency = p_to
      and (p_date is null or r.effective_date <= p_date)
    union all
    select (1 / r.rate)::numeric, r.effective_date, true
    from public.exchange_rates r
    where r.user_id = p_user and r.deleted_at is null
      and r.from_currency = p_to and r.to_currency = p_from
      and (p_date is null or r.effective_date <= p_date)
  ) x
  order by x.effective_date desc, x.is_inverse asc
  limit 1
$$;

create or replace function public.get_fx_rate(
  p_from text, p_to text, p_date date default null, p_user uuid default auth.uid())
returns numeric
language sql stable security invoker
set search_path = public, pg_temp
as $$
  select i.rate from public.get_fx_rate_info(p_from, p_to, p_date, p_user) i
$$;

-- -----------------------------------------------------------------------------
-- Requirement 3: balance of every account in ITS OWN currency
--   balance = opening + income - expense - transfer_out - fee + transfer_in
-- Only rows with occurred_on <= as_of count (default: today in user's zone);
-- later rows are reported as planned_net_minor. Soft-deleted rows never count.
-- A cross-currency transfer subtracts amount_minor from the source and adds
-- to_amount_minor to the destination. Archived accounts are excluded unless
-- p_include_inactive.
-- -----------------------------------------------------------------------------
create or replace function public.account_balances(
  p_as_of date default null, p_include_inactive boolean default false)
returns table (
  account_id             uuid,
  name                   text,
  type                   text,
  currency_code          text,
  is_active              boolean,
  sort_order             integer,
  opening_balance_minor  bigint,
  income_minor           bigint,
  expense_minor          bigint,
  transfer_in_minor      bigint,
  transfer_out_minor     bigint,
  fee_minor              bigint,
  balance_minor          bigint,
  planned_net_minor      bigint,
  as_of                  date
)
language sql stable security invoker
set search_path = public, pg_temp
as $$
  with me as (select auth.uid() as uid),
  asof as (select coalesce(p_as_of, public.user_today((select uid from me))) as d),
  mv as (
    select t.account_id as acc, t.kind as mkind, t.amount_minor as amt, t.fee_minor as fee, t.occurred_on
    from public.transactions t cross join me
    where t.user_id = me.uid and t.deleted_at is null
    union all
    select t.to_account_id, 'transfer_in', t.to_amount_minor, 0::bigint, t.occurred_on
    from public.transactions t cross join me
    where t.user_id = me.uid and t.deleted_at is null and t.kind = 'transfer'
  ),
  agg as (
    select m.acc,
      sum(m.amt) filter (where m.mkind = 'income'      and m.occurred_on <= asof.d) as inc,
      sum(m.amt) filter (where m.mkind = 'expense'     and m.occurred_on <= asof.d) as exp,
      sum(m.amt) filter (where m.mkind = 'transfer_in' and m.occurred_on <= asof.d) as tin,
      sum(m.amt) filter (where m.mkind = 'transfer'    and m.occurred_on <= asof.d) as tout,
      sum(m.fee) filter (where m.mkind = 'transfer'    and m.occurred_on <= asof.d) as fee,
      sum(case m.mkind when 'income' then m.amt when 'transfer_in' then m.amt
                       when 'expense' then -m.amt when 'transfer' then -(m.amt + m.fee) end)
          filter (where m.occurred_on > asof.d) as planned
    from mv m cross join asof
    group by m.acc
  )
  select a.id, a.name, a.type, a.currency_code, a.is_active, a.sort_order, a.opening_balance_minor,
         coalesce(g.inc, 0)::bigint, coalesce(g.exp, 0)::bigint,
         coalesce(g.tin, 0)::bigint, coalesce(g.tout, 0)::bigint, coalesce(g.fee, 0)::bigint,
         (a.opening_balance_minor + coalesce(g.inc, 0) - coalesce(g.exp, 0)
            - coalesce(g.tout, 0) - coalesce(g.fee, 0) + coalesce(g.tin, 0))::bigint,
         coalesce(g.planned, 0)::bigint,
         (select d from asof)
  from public.accounts a
  cross join me
  left join agg g on g.acc = a.id
  where a.user_id = me.uid and a.deleted_at is null and (p_include_inactive or a.is_active)
  order by a.sort_order, a.created_at, a.id
$$;

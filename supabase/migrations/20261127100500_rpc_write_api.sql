-- =============================================================================
-- 06 | Write API (RPC). All functions are SECURITY INVOKER: RLS and the table
-- triggers always apply. Every create is idempotent on client_id (ADR-002): a
-- retry returns the row that already exists instead of inserting a duplicate.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- create_transaction: income | expense | transfer
--   p = { client_id, kind, account_id, to_account_id, amount_minor,
--         to_amount_minor, fee_minor, category_id, occurred_on, note,
--         fx_rate_to_base }
-- -----------------------------------------------------------------------------
create or replace function public.create_transaction(p jsonb)
returns public.transactions
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare
  v_row    public.transactions;
  v_client uuid := nullif(p ->> 'client_id', '')::uuid;
begin
  if v_client is not null then
    select * into v_row from public.transactions t
    where t.user_id = auth.uid() and t.client_id = v_client;
    if found then return v_row; end if;
  end if;

  begin
    insert into public.transactions
      (client_id, kind, account_id, to_account_id, amount_minor, to_amount_minor,
       fee_minor, category_id, occurred_on, note, fx_rate_to_base)
    values
      (v_client,
       p ->> 'kind',
       (p ->> 'account_id')::uuid,
       nullif(p ->> 'to_account_id', '')::uuid,
       (p ->> 'amount_minor')::bigint,
       nullif(p ->> 'to_amount_minor', '')::bigint,
       coalesce(nullif(p ->> 'fee_minor', '')::bigint, 0),
       nullif(p ->> 'category_id', '')::uuid,
       nullif(p ->> 'occurred_on', '')::date,
       p ->> 'note',
       nullif(p ->> 'fx_rate_to_base', '')::numeric)
    returning * into v_row;
  exception when unique_violation then
    -- two devices retried the same client_id at once
    select * into v_row from public.transactions t
    where t.user_id = auth.uid() and t.client_id = v_client;
    if not found then raise; end if;
  end;
  return v_row;
end $$;

-- -----------------------------------------------------------------------------
-- create_split_transaction: one payment split over several accounts
--   p_parts = [ { account_id, amount_minor, fx_rate_to_base? }, ... ]  (2..20)
--   group_id = p_client_id; every part gets a deterministic client_id so a
--   retry returns the same group. All-or-nothing (single transaction).
--   Checks (optional): p_total_minor (parts must share one currency; exact
--   equality) and/or p_total_base_minor (sum of the parts in base currency,
--   tolerance = 1 minor unit per part for rounding).
-- -----------------------------------------------------------------------------
create or replace function public.create_split_transaction(
  p_client_id        uuid,
  p_kind             text,
  p_category_id      uuid,
  p_occurred_on      date,
  p_note             text,
  p_parts            jsonb,
  p_total_minor      bigint default null,
  p_total_base_minor bigint default null)
returns setof public.transactions
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare
  v_n        integer;
  v_i        integer;
  v_part     jsonb;
  v_sum_base bigint;
  v_sum      bigint;
  v_ccy      integer;
begin
  if p_client_id is null then
    raise exception 'client_id_required: a split payment needs a client_id' using errcode = '23514';
  end if;
  if p_kind not in ('income', 'expense') then
    raise exception 'split_kind_invalid: only income or expense can be split' using errcode = '23514';
  end if;
  if jsonb_typeof(p_parts) <> 'array' then
    raise exception 'split_parts_invalid: parts must be a JSON array' using errcode = '23514';
  end if;
  v_n := jsonb_array_length(p_parts);
  if v_n < 2 or v_n > 20 then
    raise exception 'split_parts_invalid: a split needs 2 to 20 parts (got %)', v_n using errcode = '23514';
  end if;

  -- retry of an already stored split => return it as is
  if exists (select 1 from public.transactions t
             where t.user_id = auth.uid() and t.group_id = p_client_id) then
    return query select * from public.transactions t
                 where t.user_id = auth.uid() and t.group_id = p_client_id
                 order by t.created_at, t.id;
    return;
  end if;

  for v_i in 0 .. v_n - 1 loop
    v_part := p_parts -> v_i;
    insert into public.transactions
      (client_id, group_id, kind, account_id, amount_minor, fx_rate_to_base,
       category_id, occurred_on, note)
    values
      (md5(p_client_id::text || ':' || v_i)::uuid,
       p_client_id, p_kind,
       (v_part ->> 'account_id')::uuid,
       (v_part ->> 'amount_minor')::bigint,
       nullif(v_part ->> 'fx_rate_to_base', '')::numeric,
       p_category_id, p_occurred_on, p_note);
  end loop;

  if p_total_minor is not null then
    select count(distinct t.currency_code), sum(t.amount_minor)
      into v_ccy, v_sum
    from public.transactions t where t.user_id = auth.uid() and t.group_id = p_client_id;
    if v_ccy > 1 then
      raise exception 'split_currency_mixed: p_total_minor requires all parts in one currency; use p_total_base_minor'
        using errcode = '23514';
    end if;
    if v_sum <> p_total_minor then
      raise exception 'split_total_mismatch: parts sum to % but total is %', v_sum, p_total_minor
        using errcode = '23514';
    end if;
  end if;

  if p_total_base_minor is not null then
    select sum(t.amount_base_minor) into v_sum_base
    from public.transactions t where t.user_id = auth.uid() and t.group_id = p_client_id;
    if abs(v_sum_base - p_total_base_minor) > v_n then
      raise exception 'split_total_mismatch: parts sum to % (base) but total is %', v_sum_base, p_total_base_minor
        using errcode = '23514';
    end if;
  end if;

  return query select * from public.transactions t
               where t.user_id = auth.uid() and t.group_id = p_client_id
               order by t.created_at, t.id;
end $$;

-- -----------------------------------------------------------------------------
-- update_transaction: patch only the keys present in p_patch (a present key
-- with null value clears the column). Last-write-wins: when p_base_version is
-- given and differs from the stored version the write STILL happens and
-- conflict = true is returned so the client can warn (ADR-002 / US-19).
-- The old row is kept in audit_log by trigger.
-- -----------------------------------------------------------------------------
create or replace function public.update_transaction(
  p_id uuid, p_patch jsonb, p_base_version integer default null)
returns jsonb
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare
  v_cur      public.transactions;
  v_new      public.transactions;
  v_conflict boolean;
begin
  select * into v_cur from public.transactions t
  where t.id = p_id and t.user_id = auth.uid() and t.deleted_at is null
  for update;
  if not found then
    raise exception 'transaction_not_found: %', p_id using errcode = 'P0002';
  end if;
  v_conflict := p_base_version is not null and p_base_version <> v_cur.version;

  update public.transactions t set
    account_id      = case when p_patch ? 'account_id'      then (p_patch ->> 'account_id')::uuid               else t.account_id end,
    to_account_id   = case when p_patch ? 'to_account_id'   then nullif(p_patch ->> 'to_account_id', '')::uuid  else t.to_account_id end,
    amount_minor    = case when p_patch ? 'amount_minor'    then (p_patch ->> 'amount_minor')::bigint           else t.amount_minor end,
    to_amount_minor = case when p_patch ? 'to_amount_minor' then nullif(p_patch ->> 'to_amount_minor', '')::bigint else t.to_amount_minor end,
    fee_minor       = case when p_patch ? 'fee_minor'       then coalesce(nullif(p_patch ->> 'fee_minor', '')::bigint, 0) else t.fee_minor end,
    category_id     = case when p_patch ? 'category_id'     then nullif(p_patch ->> 'category_id', '')::uuid    else t.category_id end,
    occurred_on     = case when p_patch ? 'occurred_on'     then (p_patch ->> 'occurred_on')::date              else t.occurred_on end,
    note            = case when p_patch ? 'note'            then p_patch ->> 'note'                             else t.note end,
    fx_rate_to_base = case when p_patch ? 'fx_rate_to_base' then (p_patch ->> 'fx_rate_to_base')::numeric       else t.fx_rate_to_base end,
    needs_review    = case when p_patch ? 'needs_review'    then (p_patch ->> 'needs_review')::boolean          else t.needs_review end,
    needs_review_reason = case when p_patch ? 'needs_review' and not (p_patch ->> 'needs_review')::boolean
                               then null else t.needs_review_reason end
  where t.id = p_id and t.user_id = auth.uid()
  returning * into v_new;

  return jsonb_build_object('conflict', v_conflict, 'row', to_jsonb(v_new));
end $$;

-- Common fields (date, category, note) of ALL parts of a split, in one statement.
create or replace function public.update_split_group(p_group_id uuid, p_patch jsonb)
returns integer
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare v_n integer;
begin
  update public.transactions t set
    occurred_on = case when p_patch ? 'occurred_on' then (p_patch ->> 'occurred_on')::date else t.occurred_on end,
    category_id = case when p_patch ? 'category_id' then nullif(p_patch ->> 'category_id', '')::uuid else t.category_id end,
    note        = case when p_patch ? 'note'        then p_patch ->> 'note' else t.note end
  where t.user_id = auth.uid() and t.group_id = p_group_id and t.deleted_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- -----------------------------------------------------------------------------
-- Soft delete / undo. A split payment is deleted and restored as a whole (E-15).
-- Returns the number of rows touched.
-- -----------------------------------------------------------------------------
create or replace function public.delete_transaction(p_id uuid)
returns integer
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare v_group uuid; v_n integer;
begin
  select t.group_id into v_group from public.transactions t
  where t.id = p_id and t.user_id = auth.uid();
  update public.transactions t set deleted_at = now()
  where t.user_id = auth.uid() and t.deleted_at is null
    and (t.id = p_id or (v_group is not null and t.group_id = v_group));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function public.restore_transaction(p_id uuid)
returns integer
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare v_group uuid; v_n integer;
begin
  select t.group_id into v_group from public.transactions t
  where t.id = p_id and t.user_id = auth.uid();
  update public.transactions t set deleted_at = null
  where t.user_id = auth.uid() and t.deleted_at is not null
    and (t.id = p_id or (v_group is not null and t.group_id = v_group));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- -----------------------------------------------------------------------------
-- Reconcile (F-26): enter the real balance; the difference is recorded as an
-- adjustment income/expense in the system 'adjust_*' categories (excluded from
-- ordinary totals). Returns the adjustment row, or a row with id NULL when the
-- account already matches.
-- -----------------------------------------------------------------------------
create or replace function public.reconcile_account(
  p_account_id uuid, p_actual_minor bigint,
  p_client_id uuid default null, p_note text default null, p_date date default null)
returns public.transactions
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare
  v_bal  bigint;
  v_diff bigint;
  v_cat  uuid;
  v_row  public.transactions;
begin
  select b.balance_minor into v_bal
  from public.account_balances(null, true) b where b.account_id = p_account_id;
  if not found then
    raise exception 'account_not_found: %', p_account_id using errcode = '23503';
  end if;

  v_diff := p_actual_minor - v_bal;
  if v_diff = 0 then return v_row; end if;

  select c.id into v_cat from public.categories c
  where c.user_id = auth.uid() and c.deleted_at is null
    and c.system_key = case when v_diff > 0 then 'adjust_income' else 'adjust_expense' end;
  if v_cat is null then
    raise exception 'category_missing: adjustment category not found, call seed_defaults()' using errcode = '23503';
  end if;

  return public.create_transaction(jsonb_build_object(
    'client_id',    p_client_id,
    'kind',         case when v_diff > 0 then 'income' else 'expense' end,
    'account_id',   p_account_id,
    'amount_minor', abs(v_diff),
    'category_id',  v_cat,
    'occurred_on',  coalesce(p_date, public.user_today()),
    'note',         coalesce(p_note, 'تسوية رصيد')));
end $$;

-- -----------------------------------------------------------------------------
-- Exchange rates
-- -----------------------------------------------------------------------------
create or replace function public.upsert_exchange_rate(
  p_from text, p_to text, p_rate numeric,
  p_date date default null, p_source text default 'manual')
returns public.exchange_rates
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare v_row public.exchange_rates;
begin
  insert into public.exchange_rates (from_currency, to_currency, rate, effective_date, source)
  values (p_from, p_to, p_rate, coalesce(p_date, public.user_today()), p_source)
  on conflict (user_id, from_currency, to_currency, effective_date) where deleted_at is null
  do update set rate = excluded.rate, source = excluded.source
  returning * into v_row;
  return v_row;
end $$;

-- Transactions whose stored rate differs from the rate in force on their date
-- today (nearest earlier rate). Read-only helper for the re-valuation below.
create or replace function public.fx_recompute_candidates(p_from date, p_to date)
returns table (id uuid, new_rate numeric, old_base bigint, new_base bigint)
language sql stable security invoker
set search_path = public, pg_temp
as $$
  select t.id, r.rate, t.amount_base_minor,
         public.convert_minor(t.amount_minor, r.rate, cf.minor_unit_digits, cb.minor_unit_digits)
  from public.transactions t
  join public.currencies cf on cf.code = t.currency_code
  join public.currencies cb on cb.code = t.base_currency_code
  cross join lateral (
    select round(public.get_fx_rate(t.currency_code, t.base_currency_code, t.occurred_on), 10) as rate) r
  where t.user_id = auth.uid() and t.deleted_at is null
    and t.currency_code <> t.base_currency_code
    and t.occurred_on between p_from and p_to
    and r.rate is not null
    and r.rate is distinct from t.fx_rate_to_base
$$;

-- Explicit, user-confirmed re-valuation of stored transactions (US-08 / E-11).
-- Editing an exchange_rates row NEVER does this by itself. p_apply = false is a
-- dry run that only reports the effect on the transaction amounts (fees ignored
-- in the preview figures).
create or replace function public.recompute_transaction_fx(
  p_from date, p_to date, p_apply boolean default false)
returns table (tx_count integer, base_before_minor bigint, base_after_minor bigint)
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare v_n integer; v_before bigint; v_after bigint;
begin
  select count(*)::integer, coalesce(sum(c.old_base), 0)::bigint, coalesce(sum(c.new_base), 0)::bigint
    into v_n, v_before, v_after
  from public.fx_recompute_candidates(p_from, p_to) c;

  if p_apply then
    update public.transactions t set fx_rate_to_base = c.new_rate
    from public.fx_recompute_candidates(p_from, p_to) c
    where t.id = c.id;                       -- tx_prepare() recomputes the base amounts
  end if;

  return query select v_n, v_before, v_after;
end $$;

-- -----------------------------------------------------------------------------
-- Merge two categories of the same kind (US-09): move every transaction, then
-- soft-delete the source.
-- -----------------------------------------------------------------------------
create or replace function public.merge_categories(p_from uuid, p_into uuid)
returns integer
language plpgsql security invoker
set search_path = public, pg_temp
as $$
declare v_n integer; v_kind_a text; v_kind_b text;
begin
  select c.kind into v_kind_a from public.categories c where c.id = p_from and c.user_id = auth.uid();
  select c.kind into v_kind_b from public.categories c where c.id = p_into and c.user_id = auth.uid();
  if v_kind_a is null or v_kind_b is null then
    raise exception 'category_not_found' using errcode = '23503';
  end if;
  if p_from = p_into or v_kind_a <> v_kind_b then
    raise exception 'category_merge_invalid: categories must differ and have the same kind' using errcode = '23514';
  end if;

  update public.transactions t set category_id = p_into
  where t.user_id = auth.uid() and t.category_id = p_from;
  get diagnostics v_n = row_count;

  update public.categories c set deleted_at = now(), is_active = false
  where c.id = p_from and c.user_id = auth.uid();
  return v_n;
end $$;

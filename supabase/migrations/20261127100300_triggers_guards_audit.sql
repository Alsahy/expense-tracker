-- =============================================================================
-- 04 | Triggers: row touch (updated_at/seq/version), guards, money preparation,
--      split-group integrity, audit log
-- Business-rule violations raise SQLSTATE 23514 (check_violation) with a
-- machine-readable message prefix; missing references 23503; missing FX rate P0002.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- touch: updated_at, version, seq (delta-sync cursor). Callers cannot forge them.
-- -----------------------------------------------------------------------------
create or replace function app_private.touch_row()
returns trigger language plpgsql as $$
begin
  if TG_OP = 'INSERT' then
    NEW.created_at := coalesce(NEW.created_at, now());
    NEW.version    := 1;
  else
    NEW.created_at := OLD.created_at;
    NEW.version    := OLD.version + 1;
  end if;
  NEW.updated_at := now();
  NEW.seq        := nextval('public.sync_seq');
  return NEW;
end $$;

-- user_id never changes. Runs FIRST (trg_00_*) so the error is this one and not a
-- side effect of another guard.
create or replace function app_private.user_id_immutable()
returns trigger language plpgsql as $$
begin
  if NEW.user_id is distinct from OLD.user_id then
    raise exception 'user_id_immutable: user_id cannot be changed' using errcode = '23514';
  end if;
  return NEW;
end $$;

-- -----------------------------------------------------------------------------
-- user_settings guard: valid time zone, active base currency
-- -----------------------------------------------------------------------------
create or replace function app_private.user_settings_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  perform now() at time zone NEW.timezone;   -- raises 22023 for an unknown zone
  if (TG_OP = 'INSERT' or NEW.base_currency is distinct from OLD.base_currency)
     and not exists (select 1 from public.currencies c where c.code = NEW.base_currency and c.is_active) then
    raise exception 'base_currency_inactive: %', NEW.base_currency using errcode = '23514';
  end if;
  return NEW;
end $$;

-- -----------------------------------------------------------------------------
-- accounts guard
--  * new account / currency change needs an active currency
--  * currency is locked once ANY transaction (even soft-deleted) references the account
--  * soft delete is refused while live transactions exist -> archive (is_active=false)
--  * hard DELETE of an account with transactions is refused by the composite FKs
-- -----------------------------------------------------------------------------
create or replace function app_private.accounts_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if (TG_OP = 'INSERT' or NEW.currency_code is distinct from OLD.currency_code)
     and not exists (select 1 from public.currencies c where c.code = NEW.currency_code and c.is_active) then
    raise exception 'currency_inactive: %', NEW.currency_code using errcode = '23514';
  end if;

  if TG_OP = 'UPDATE' then
    if NEW.currency_code is distinct from OLD.currency_code
       and exists (select 1 from public.transactions t
                   where t.user_id = OLD.user_id and (t.account_id = OLD.id or t.to_account_id = OLD.id)) then
      raise exception 'account_currency_locked: account % already has transactions', OLD.id using errcode = '23514';
    end if;

    if OLD.deleted_at is null and NEW.deleted_at is not null
       and exists (select 1 from public.transactions t
                   where t.user_id = OLD.user_id and t.deleted_at is null
                     and (t.account_id = OLD.id or t.to_account_id = OLD.id)) then
      raise exception 'account_has_transactions: archive the account (is_active = false) instead of deleting it'
        using errcode = '23514';
    end if;
  end if;
  return NEW;
end $$;

-- -----------------------------------------------------------------------------
-- categories guard: cannot soft-delete a system category or one with live
-- transactions (stop it with is_active = false, or merge instead)
-- -----------------------------------------------------------------------------
create or replace function app_private.categories_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if TG_OP = 'UPDATE' and OLD.deleted_at is null and NEW.deleted_at is not null then
    if OLD.is_system then
      raise exception 'category_is_system: system categories can be deactivated, not deleted' using errcode = '23514';
    end if;
    if exists (select 1 from public.transactions t
               where t.user_id = OLD.user_id and t.category_id = OLD.id and t.deleted_at is null) then
      raise exception 'category_has_transactions: deactivate or merge the category instead' using errcode = '23514';
    end if;
  end if;
  return NEW;
end $$;

-- -----------------------------------------------------------------------------
-- transactions: prepare money fields (the heart of requirements 3.1 / 3.2)
--  1. occurred_on defaults to the user's today
--  2. currency_code must equal the account's currency (filled when omitted;
--     on an account change it follows the new account unless set explicitly)
--  3. fx_rate_to_base: 1 when currency = base; else supplied, else looked up
--     (nearest rate on/before occurred_on); no rate => error fx_rate_missing
--  4. amount_base_minor / fee_base_minor computed once (half-up) and then kept;
--     recomputed only when amount/fee/rate/currency change and the caller did
--     not set them explicitly. Changing an exchange_rates row never touches
--     existing transactions.
--  5. transfers: same currency => to_amount = amount; different => required
--  6. category kind must match; inactive/archived accounts or categories are
--     ACCEPTED but flagged needs_review (offline entries must never be lost - E-08)
-- -----------------------------------------------------------------------------
create or replace function app_private.tx_prepare()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  v_acc          public.accounts;
  v_to           public.accounts;
  v_cat          public.categories;
  v_rate         record;
  v_src_digits   smallint;
  v_base_digits  smallint;
  v_need_rate    boolean := false;
  v_refs_changed boolean;
  v_flags        text[]  := '{}';
begin
  if NEW.occurred_on is null then
    NEW.occurred_on := public.user_today(NEW.user_id);
  end if;

  v_refs_changed := TG_OP = 'INSERT'
    or NEW.account_id    is distinct from OLD.account_id
    or NEW.to_account_id is distinct from OLD.to_account_id
    or NEW.category_id   is distinct from OLD.category_id;

  -- ---- source account & currency -------------------------------------------
  select * into v_acc from public.accounts a where a.id = NEW.account_id and a.user_id = NEW.user_id;
  if not found then
    raise exception 'account_not_found: %', NEW.account_id using errcode = '23503';
  end if;

  if TG_OP = 'INSERT' then
    if NEW.currency_code is null then
      NEW.currency_code := v_acc.currency_code;
    elsif NEW.currency_code <> v_acc.currency_code then
      raise exception 'currency_mismatch: transaction in % but account is %', NEW.currency_code, v_acc.currency_code
        using errcode = '23514';
    end if;
  else
    if NEW.account_id is distinct from OLD.account_id
       and NEW.currency_code is not distinct from OLD.currency_code then
      NEW.currency_code := v_acc.currency_code;             -- follow the new account
    elsif NEW.currency_code is distinct from v_acc.currency_code then
      raise exception 'currency_mismatch: transaction in % but account is %', NEW.currency_code, v_acc.currency_code
        using errcode = '23514';
    end if;
  end if;

  -- ---- base currency (fixed per row) ----------------------------------------
  if TG_OP = 'INSERT' then
    NEW.base_currency_code := coalesce(NEW.base_currency_code, public.user_base_currency(NEW.user_id));
  elsif NEW.base_currency_code is distinct from OLD.base_currency_code then
    raise exception 'base_currency_immutable: base_currency_code of a recorded transaction cannot change'
      using errcode = '23514';
  end if;

  -- ---- fx rate -------------------------------------------------------------
  if NEW.currency_code = NEW.base_currency_code then
    NEW.fx_rate_to_base := 1;
  else
    if TG_OP = 'INSERT' then
      v_need_rate := NEW.fx_rate_to_base is null;
    else
      v_need_rate := NEW.currency_code is distinct from OLD.currency_code
                     and NEW.fx_rate_to_base is not distinct from OLD.fx_rate_to_base;
    end if;
    if v_need_rate then
      select * into v_rate
      from public.get_fx_rate_info(NEW.currency_code, NEW.base_currency_code, NEW.occurred_on, NEW.user_id);
      if not found or v_rate.rate is null then
        raise exception 'fx_rate_missing: no % -> % rate on or before %',
          NEW.currency_code, NEW.base_currency_code, NEW.occurred_on using errcode = 'P0002';
      end if;
      NEW.fx_rate_to_base := round(v_rate.rate, 10);
    end if;
  end if;

  -- ---- base amounts --------------------------------------------------------
  select c.minor_unit_digits into v_src_digits  from public.currencies c where c.code = NEW.currency_code;
  select c.minor_unit_digits into v_base_digits from public.currencies c where c.code = NEW.base_currency_code;
  if v_src_digits is null or v_base_digits is null then
    raise exception 'currency_unknown' using errcode = '23503';
  end if;

  if TG_OP = 'INSERT' then
    if NEW.amount_base_minor is null then
      NEW.amount_base_minor := public.convert_minor(NEW.amount_minor, NEW.fx_rate_to_base, v_src_digits, v_base_digits);
    end if;
    if NEW.fee_minor > 0 and NEW.fee_base_minor = 0 then
      NEW.fee_base_minor := public.convert_minor(NEW.fee_minor, NEW.fx_rate_to_base, v_src_digits, v_base_digits);
    end if;
  else
    if (NEW.amount_minor is distinct from OLD.amount_minor
        or NEW.fx_rate_to_base is distinct from OLD.fx_rate_to_base
        or NEW.currency_code is distinct from OLD.currency_code)
       and NEW.amount_base_minor is not distinct from OLD.amount_base_minor then
      NEW.amount_base_minor := public.convert_minor(NEW.amount_minor, NEW.fx_rate_to_base, v_src_digits, v_base_digits);
    end if;
    if (NEW.fee_minor is distinct from OLD.fee_minor
        or NEW.fx_rate_to_base is distinct from OLD.fx_rate_to_base
        or NEW.currency_code is distinct from OLD.currency_code)
       and NEW.fee_base_minor is not distinct from OLD.fee_base_minor then
      NEW.fee_base_minor := public.convert_minor(NEW.fee_minor, NEW.fx_rate_to_base, v_src_digits, v_base_digits);
    end if;
  end if;

  -- ---- accounts / categories state -----------------------------------------
  if v_refs_changed and (v_acc.deleted_at is not null or not v_acc.is_active) then
    v_flags := array_append(v_flags, 'account_inactive');
  end if;

  if NEW.kind = 'transfer' then
    select * into v_to from public.accounts a where a.id = NEW.to_account_id and a.user_id = NEW.user_id;
    if not found then
      raise exception 'to_account_not_found: %', NEW.to_account_id using errcode = '23503';
    end if;

    if v_to.currency_code = v_acc.currency_code then
      if NEW.to_amount_minor is null
         or (TG_OP = 'UPDATE' and NEW.to_amount_minor is not distinct from OLD.to_amount_minor) then
        NEW.to_amount_minor := NEW.amount_minor;
      elsif NEW.to_amount_minor <> NEW.amount_minor then
        raise exception 'transfer_amount_mismatch: same-currency transfer must have to_amount = amount (use fee_minor for fees)'
          using errcode = '23514';
      end if;
    elsif NEW.to_amount_minor is null then
      raise exception 'to_amount_required: transfer between % and % needs to_amount_minor',
        v_acc.currency_code, v_to.currency_code using errcode = '23514';
    end if;

    if v_refs_changed and (v_to.deleted_at is not null or not v_to.is_active) then
      v_flags := array_append(v_flags, 'to_account_inactive');
    end if;
  elsif NEW.category_id is not null then
    select * into v_cat from public.categories c where c.id = NEW.category_id and c.user_id = NEW.user_id;
    if not found then
      raise exception 'category_not_found: %', NEW.category_id using errcode = '23503';
    end if;
    if v_cat.kind <> NEW.kind then
      raise exception 'category_kind_mismatch: % transaction cannot use a % category', NEW.kind, v_cat.kind
        using errcode = '23514';
    end if;
    if v_refs_changed and (v_cat.deleted_at is not null or not v_cat.is_active) then
      v_flags := array_append(v_flags, 'category_inactive');
    end if;
  end if;

  if array_length(v_flags, 1) > 0 then
    NEW.needs_review        := true;
    NEW.needs_review_reason := array_to_string(v_flags, ',');
  end if;

  return NEW;
end $$;

-- -----------------------------------------------------------------------------
-- split group integrity: every part of a group shares kind, date and category
-- (statement-level visibility: a single UPDATE moving the whole group passes)
-- -----------------------------------------------------------------------------
create or replace function app_private.tx_group_check()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if (select count(*) from (
        select distinct t.kind, t.occurred_on, t.category_id
        from public.transactions t
        where t.user_id = NEW.user_id and t.group_id = NEW.group_id) g) > 1 then
    raise exception 'split_group_inconsistent: all parts of group % must share kind, date and category', NEW.group_id
      using errcode = '23514';
  end if;
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- audit: who changed what (old/new row as JSON). SECURITY DEFINER because users
-- have no write access to audit_log.
-- -----------------------------------------------------------------------------
create or replace function app_private.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb; v_new jsonb; v_user uuid; v_row uuid;
begin
  if TG_OP in ('UPDATE', 'DELETE') then v_old := to_jsonb(OLD); end if;
  if TG_OP in ('INSERT', 'UPDATE') then v_new := to_jsonb(NEW); end if;
  v_user := coalesce((v_new ->> 'user_id')::uuid, (v_old ->> 'user_id')::uuid);
  v_row  := coalesce((coalesce(v_new, v_old) ->> 'id')::uuid, v_user);
  insert into public.audit_log (user_id, table_name, row_id, op, old_row, new_row, changed_by)
  values (v_user, TG_TABLE_NAME, v_row, TG_OP, v_old, v_new, auth.uid());
  return null;
end $$;

-- -----------------------------------------------------------------------------
-- Attach (BEFORE triggers fire alphabetically: 10_ guard/prepare -> 90_ touch)
-- -----------------------------------------------------------------------------
create trigger trg_00_immutable before update on public.user_settings
  for each row execute function app_private.user_id_immutable();
create trigger trg_00_immutable before update on public.accounts
  for each row execute function app_private.user_id_immutable();
create trigger trg_00_immutable before update on public.categories
  for each row execute function app_private.user_id_immutable();
create trigger trg_00_immutable before update on public.exchange_rates
  for each row execute function app_private.user_id_immutable();
create trigger trg_00_immutable before update on public.transactions
  for each row execute function app_private.user_id_immutable();

create trigger trg_10_guard    before insert or update on public.user_settings
  for each row execute function app_private.user_settings_guard();
create trigger trg_10_guard    before insert or update on public.accounts
  for each row execute function app_private.accounts_guard();
create trigger trg_10_guard    before update on public.categories
  for each row execute function app_private.categories_guard();
create trigger trg_10_prepare  before insert or update on public.transactions
  for each row execute function app_private.tx_prepare();

create trigger trg_90_touch before insert or update on public.user_settings
  for each row execute function app_private.touch_row();
create trigger trg_90_touch before insert or update on public.accounts
  for each row execute function app_private.touch_row();
create trigger trg_90_touch before insert or update on public.categories
  for each row execute function app_private.touch_row();
create trigger trg_90_touch before insert or update on public.exchange_rates
  for each row execute function app_private.touch_row();
create trigger trg_90_touch before insert or update on public.transactions
  for each row execute function app_private.touch_row();

create trigger trg_50_group_check after insert or update on public.transactions
  for each row when (NEW.group_id is not null)
  execute function app_private.tx_group_check();

create trigger trg_95_audit after insert or update or delete on public.user_settings
  for each row execute function app_private.audit_row();
create trigger trg_95_audit after insert or update or delete on public.accounts
  for each row execute function app_private.audit_row();
create trigger trg_95_audit after insert or update or delete on public.categories
  for each row execute function app_private.audit_row();
create trigger trg_95_audit after insert or update or delete on public.exchange_rates
  for each row execute function app_private.audit_row();
create trigger trg_95_audit after insert or update or delete on public.transactions
  for each row execute function app_private.audit_row();

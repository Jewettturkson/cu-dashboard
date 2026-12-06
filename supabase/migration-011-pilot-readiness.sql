-- ============================================================
-- Migration 011: Pilot readiness
-- 1. Corrections: a wrong entry is fixed with a REVERSAL entry
--    (the ledger stays append-only; nothing is edited or deleted).
-- 2. Totals computed in the database, so reports cannot silently
--    stop at the API's 1,000-row page limit.
-- 3. Clients assigned to a banker + "collected today" lookup,
--    for the banker's daily route checklist.
-- 4. SMS receipt settings managed from the app (API key is
--    write-only: it can be saved but never read back).
-- 5. Offline deposits are dated when they were collected, not
--    when they synced, within safe limits.
-- Run in the Supabase SQL editor after migration 010.
-- Safe to re-run.
-- ============================================================

-- ── 1. Reversal entries ──────────────────────────────────────
alter table transactions
  add column if not exists reverses_id uuid references transactions(id);

-- One reversal per original, enforced by the database.
create unique index if not exists transactions_reverses_once
  on transactions (reverses_id) where reverses_id is not null;

alter table transactions drop constraint if exists transactions_type_check;
alter table transactions add constraint transactions_type_check
  check (type in ('deposit', 'withdrawal', 'opening', 'reversal'));

-- A reversal always points at its original; nothing else may.
alter table transactions drop constraint if exists transactions_reversal_link;
alter table transactions add constraint transactions_reversal_link
  check ((type = 'reversal') = (reverses_id is not null));

-- Guard every reversal at the door, whichever code path inserts it.
-- The reversal must mirror its original exactly (same client,
-- amount, method, banker), carry a reason, and never take a
-- balance below zero.
create or replace function validate_reversal()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  orig transactions%rowtype;
  bal numeric;
begin
  if NEW.type <> 'reversal' then
    return NEW;
  end if;

  select * into orig from transactions where id = NEW.reverses_id;
  if not found then
    raise exception 'The entry to correct was not found';
  end if;
  if orig.org_id is distinct from NEW.org_id then
    raise exception 'Entry belongs to a different organization';
  end if;
  if orig.type = 'reversal' then
    raise exception 'A correction cannot itself be reversed. Record the right entry instead.';
  end if;
  if NEW.client_id is distinct from orig.client_id
     or NEW.amount is distinct from orig.amount
     or NEW.method is distinct from orig.method
     or NEW.banker_id is distinct from orig.banker_id then
    raise exception 'A correction must match the original entry exactly';
  end if;
  if coalesce(btrim(NEW.notes), '') = '' then
    raise exception 'A reason is required for a correction';
  end if;

  -- Undoing a deposit takes money back out of the balance.
  if orig.type in ('deposit', 'opening') then
    select balance into bal from accounts where client_id = orig.client_id;
    if coalesce(bal, 0) < orig.amount then
      raise exception 'Cannot reverse: the client''s balance is GHS %, less than the GHS % being reversed. Part of this money has already been withdrawn.',
        coalesce(bal, 0), orig.amount;
    end if;
  end if;

  return NEW;
end;
$$;

-- Named to sort AFTER stamp_org_transactions (BEFORE triggers fire
-- in name order), so org_id is already filled in when this runs.
drop trigger if exists validate_reversal_transactions on transactions;
create trigger validate_reversal_transactions before insert on transactions
  for each row execute function validate_reversal();

-- Balance trigger: a reversal moves the balance the opposite way
-- to its original.
create or replace function update_account_balance()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_orig_type text;
begin
  if NEW.type in ('deposit', 'opening') then
    insert into accounts (client_id, org_id, balance, last_updated)
    values (NEW.client_id, NEW.org_id, NEW.amount, now())
    on conflict (client_id)
    do update set balance = accounts.balance + NEW.amount, last_updated = now();
  elsif NEW.type = 'withdrawal' then
    update accounts
    set balance = balance - NEW.amount, last_updated = now()
    where client_id = NEW.client_id;
  elsif NEW.type = 'reversal' then
    select type into v_orig_type from transactions where id = NEW.reverses_id;
    if v_orig_type = 'withdrawal' then
      update accounts
      set balance = balance + NEW.amount, last_updated = now()
      where client_id = NEW.client_id;
    else
      update accounts
      set balance = balance - NEW.amount, last_updated = now()
      where client_id = NEW.client_id;
    end if;
  end if;
  return NEW;
end;
$$;

-- The one way the app records a correction. Admin only.
create or replace function reverse_transaction(p_transaction_id uuid, p_reason text)
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  orig transactions%rowtype;
  new_id uuid;
begin
  if not is_admin() then
    raise exception 'Only admins can correct an entry';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'A reason is required for a correction';
  end if;

  -- Lock the original so two admins cannot reverse it at once.
  select * into orig from transactions
  where id = p_transaction_id and org_id = my_org_id()
  for update;
  if not found then
    raise exception 'Entry not found';
  end if;
  if exists (select 1 from transactions where reverses_id = orig.id) then
    raise exception 'This entry has already been reversed';
  end if;

  insert into transactions (client_id, banker_id, org_id, amount, type, method, notes, reverses_id)
  values (
    orig.client_id, orig.banker_id, orig.org_id, orig.amount, 'reversal', orig.method,
    'Reverses ' || orig.type || ' of ' || to_char(orig.created_at at time zone 'UTC', 'DD Mon YYYY')
      || ': ' || btrim(p_reason),
    orig.id
  )
  returning id into new_id;

  return new_id;
end;
$$;

-- SMS receipt: tell the client when an entry on their account is
-- corrected, with the new balance. (Same best-effort rules as
-- migration 008: an SMS failure never blocks a money record.)
create or replace function send_sms_receipt()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  cfg org_sms_config%rowtype;
  v_phone text;
  v_bal numeric;
  v_org_name text;
  v_msg text;
  v_orig_type text;
begin
  if NEW.type not in ('deposit', 'withdrawal', 'reversal') then return NEW; end if;

  select * into cfg from org_sms_config where org_id = NEW.org_id and enabled = true;
  if not found or cfg.api_key is null then return NEW; end if;

  select coalesce(momo_number, phone) into v_phone from clients where id = NEW.client_id;
  if v_phone is null or v_phone = '' then return NEW; end if;
  -- Local format 024xxxxxxx → international 23324xxxxxxx
  if left(v_phone, 1) = '0' then v_phone := '233' || substr(v_phone, 2); end if;

  -- Runs after the balance trigger (alphabetical order), so this is the NEW balance
  select balance into v_bal from accounts where client_id = NEW.client_id;
  select name into v_org_name from organizations where id = NEW.org_id;

  if NEW.type = 'reversal' then
    select type into v_orig_type from transactions where id = NEW.reverses_id;
    v_msg := 'Correction: a ' || case when v_orig_type = 'withdrawal' then 'withdrawal' else 'deposit' end
      || ' of GHS ' || NEW.amount || ' on your account was reversed.';
  elsif NEW.type = 'deposit' then
    v_msg := 'Deposit of GHS ' || NEW.amount || ' received.';
  else
    v_msg := 'Withdrawal of GHS ' || NEW.amount || ' paid out.';
  end if;
  v_msg := v_msg || ' New balance: GHS ' || coalesce(v_bal, 0) || '. - ' || coalesce(v_org_name, 'Credit Union');

  begin
    perform net.http_post(
      url := 'https://sms.arkesel.com/api/v2/sms/send',
      headers := jsonb_build_object('api-key', cfg.api_key, 'Content-Type', 'application/json'),
      body := jsonb_build_object(
        'sender', coalesce(cfg.sender_id, 'CUDash'),
        'message', v_msg,
        'recipients', jsonb_build_array(v_phone)
      )
    );
  exception when others then
    null;  -- receipts are best-effort; the ledger entry always stands
  end;

  return NEW;
end;
$$;

-- ── 2. Totals computed in the database ───────────────────────
-- These run with the CALLER's permissions (no security definer),
-- so row-level security applies exactly as it does to a normal
-- query: an admin gets their union, a banker gets their own rows.
-- A reversed entry counts for nothing; the reversal rows
-- themselves are never summed.

create or replace function deposit_total(p_from timestamptz, p_to timestamptz default null)
returns numeric
language sql stable
set search_path = public
as $$
  select coalesce(sum(t.amount), 0)
  from transactions t
  where t.type = 'deposit'
    and t.created_at >= p_from
    and (p_to is null or t.created_at < p_to)
    and not exists (select 1 from transactions r where r.reverses_id = t.id);
$$;

-- One row per banker for one Accra day (Ghana is UTC all year).
-- A correction lands on the day of the ORIGINAL entry, so a
-- mistake fixed the next morning still repairs yesterday's report.
create or replace function daily_reconciliation(p_day date)
returns table (
  banker_id uuid,
  banker_name text,
  cash_in numeric,
  momo_in numeric,
  cash_out numeric,
  momo_out numeric,
  txn_count bigint,
  reversed_count bigint,
  reversed_amount numeric
)
language sql stable
set search_path = public
as $$
  with day_txns as (
    select t.banker_id, t.amount, t.type, t.method,
           exists (select 1 from transactions r where r.reverses_id = t.id) as reversed
    from transactions t
    where t.type in ('deposit', 'withdrawal')
      and t.created_at >= (p_day::timestamp at time zone 'UTC')
      and t.created_at <  ((p_day + 1)::timestamp at time zone 'UTC')
  )
  select
    d.banker_id,
    coalesce(max(b.full_name), 'Office / no banker'),
    coalesce(sum(d.amount) filter (where not d.reversed and d.type = 'deposit'    and d.method = 'cash'), 0),
    coalesce(sum(d.amount) filter (where not d.reversed and d.type = 'deposit'    and d.method = 'momo'), 0),
    coalesce(sum(d.amount) filter (where not d.reversed and d.type = 'withdrawal' and d.method = 'cash'), 0),
    coalesce(sum(d.amount) filter (where not d.reversed and d.type = 'withdrawal' and d.method = 'momo'), 0),
    count(*) filter (where not d.reversed),
    count(*) filter (where d.reversed),
    coalesce(sum(d.amount) filter (where d.reversed), 0)
  from day_txns d
  left join bankers b on b.id = d.banker_id
  group by d.banker_id;
$$;

-- Lifetime figures per banker for the Bankers page.
create or replace function banker_stats()
returns table (banker_id uuid, txn_count bigint, deposit_total numeric)
language sql stable
set search_path = public
as $$
  select t.banker_id,
         count(*),
         coalesce(sum(t.amount) filter (where t.type = 'deposit'), 0)
  from transactions t
  where t.banker_id is not null
    and t.type in ('deposit', 'withdrawal')
    and not exists (select 1 from transactions r where r.reverses_id = t.id)
  group by t.banker_id;
$$;

-- ── 3. Banker assignment + daily route ───────────────────────
alter table clients
  add column if not exists assigned_banker_id uuid references bankers(id) on delete set null;

create index if not exists clients_assigned_banker_idx
  on clients (assigned_banker_id) where assigned_banker_id is not null;

-- A client can only be assigned to a banker of the same union.
create or replace function validate_client_banker()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if NEW.assigned_banker_id is not null then
    if (select org_id from bankers where id = NEW.assigned_banker_id) is distinct from NEW.org_id then
      raise exception 'Banker belongs to a different organization';
    end if;
  end if;
  return NEW;
end;
$$;

-- Named to sort after stamp_org_clients, so org_id is set first.
drop trigger if exists validate_client_banker_clients on clients;
create trigger validate_client_banker_clients
  before insert or update of assigned_banker_id on clients
  for each row execute function validate_client_banker();

-- Which clients already have a deposit today (Accra day)?
-- Bankers cannot read other people's transactions, so this
-- SECURITY DEFINER lookup answers one yes/no question per client
-- and nothing else: no amounts, no balances. A banker is told
-- only about clients assigned to them or that they collected from
-- themselves; an admin is told about the whole union.
-- This is what lets a deposit made another way (at the office, or
-- by mobile money later) tick the client off the banker's route.
create or replace function collected_today()
returns setof uuid
language sql stable security definer
set search_path = public
as $$
  select distinct t.client_id
  from transactions t
  join clients c on c.id = t.client_id
  where t.org_id = my_org_id()
    and t.type = 'deposit'
    and t.created_at >= (((now() at time zone 'UTC')::date)::timestamp at time zone 'UTC')
    and not exists (select 1 from transactions r where r.reverses_id = t.id)
    and (
      is_admin()
      or c.assigned_banker_id = my_banker_id()
      or t.banker_id = my_banker_id()
    );
$$;

-- Audit trigger: record who a client is assigned to, and which
-- entry a reversal corrects. (Full redefinition; otherwise as in
-- migration 006.)
create or replace function log_audit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_name  text;
  v_role  text;
  v_action text;
  v_details jsonb;
  v_verb text := case TG_OP when 'INSERT' then 'create' else 'update' end;
begin
  select full_name, role into v_name, v_role from profiles where id = v_actor;

  if TG_TABLE_NAME = 'transactions' then
    v_action := 'transaction.' || NEW.type;
    v_details := jsonb_build_object(
      'amount', NEW.amount, 'method', NEW.method,
      'client_id', NEW.client_id,
      'client_name', (select full_name from clients where id = NEW.client_id),
      'banker_id', NEW.banker_id,
      'banker_name', (select full_name from bankers where id = NEW.banker_id),
      'notes', NEW.notes,
      'reverses_id', NEW.reverses_id
    );
  elsif TG_TABLE_NAME = 'withdrawal_requests' then
    v_action := 'withdrawal.' || case when TG_OP = 'INSERT' then 'requested' else NEW.status end;
    v_details := jsonb_build_object(
      'amount', NEW.amount, 'method', NEW.method,
      'client_id', NEW.client_id,
      'client_name', (select full_name from clients where id = NEW.client_id),
      'banker_name', (select full_name from bankers where id = NEW.banker_id),
      'status', NEW.status
    );
  elsif TG_TABLE_NAME = 'clients' then
    v_action := 'client.' || v_verb;
    v_details := jsonb_build_object(
      'client_name', NEW.full_name, 'account_number', NEW.account_number, 'is_active', NEW.is_active,
      'assigned_banker', (select full_name from bankers where id = NEW.assigned_banker_id)
    );
  elsif TG_TABLE_NAME = 'bankers' then
    v_action := 'banker.' || v_verb;
    v_details := jsonb_build_object(
      'banker_name', NEW.full_name, 'employee_id', NEW.employee_id, 'is_active', NEW.is_active
    );
  else
    v_action := TG_TABLE_NAME || '.' || v_verb;
  end if;

  insert into audit_log (actor_id, actor_name, actor_role, action, entity, entity_id, details, org_id)
  values (v_actor, coalesce(v_name, 'system'), coalesce(v_role, 'unknown'), v_action, TG_TABLE_NAME, NEW.id, v_details, NEW.org_id);

  return NEW;
end;
$$;

-- ── 4. SMS receipt settings from the app ─────────────────────
-- org_sms_config keeps RLS on with zero policies (migration 008),
-- so the API key is unreadable through the API. These two admin
-- functions are the only way in: one reports whether a key is
-- saved (never the key itself), the other saves settings.

create or replace function get_sms_settings()
returns table (enabled boolean, sender_id text, has_key boolean)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Only admins can view SMS settings';
  end if;
  return query
    select coalesce(c.enabled, false),
           coalesce(c.sender_id, 'CUDash'),
           coalesce(c.api_key, '') <> ''
    from (select my_org_id() as org_id) o
    left join org_sms_config c on c.org_id = o.org_id;
end;
$$;

create or replace function save_sms_settings(
  p_enabled boolean,
  p_sender_id text,
  p_api_key text default null   -- null or empty keeps the saved key
)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid := my_org_id();
  v_sender text := btrim(coalesce(p_sender_id, ''));
  v_key text := nullif(btrim(coalesce(p_api_key, '')), '');
  v_name text;
begin
  if not is_admin() then
    raise exception 'Only admins can change SMS settings';
  end if;
  if v_org is null then
    raise exception 'No organization context';
  end if;
  -- Networks show at most 11 characters as the sender name.
  if v_sender !~ '^[A-Za-z0-9 ]{1,11}$' then
    raise exception 'Sender name must be 1 to 11 letters, digits or spaces';
  end if;

  insert into org_sms_config (org_id, enabled, api_key, sender_id)
  values (v_org, p_enabled, v_key, v_sender)
  on conflict (org_id) do update
    set enabled   = excluded.enabled,
        sender_id = excluded.sender_id,
        api_key   = coalesce(excluded.api_key, org_sms_config.api_key);

  if p_enabled and not exists (
    select 1 from org_sms_config where org_id = v_org and coalesce(api_key, '') <> ''
  ) then
    raise exception 'Add an Arkesel API key before turning receipts on';
  end if;

  select full_name into v_name from profiles where id = auth.uid();
  insert into audit_log (actor_id, actor_name, actor_role, action, entity, entity_id, details, org_id)
  values (
    auth.uid(), coalesce(v_name, 'unknown'), 'admin', 'settings.sms', 'org_sms_config', v_org,
    jsonb_build_object('enabled', p_enabled, 'sender_id', v_sender, 'key_changed', v_key is not null),
    v_org
  );
end;
$$;

-- ── 5. Offline deposits keep the time they were collected ────
-- A deposit taken with no signal reaches the server later, and
-- used to be dated at sync time: collected at 5 pm, synced next
-- morning, it landed on the wrong day's reconciliation. The app
-- now sends the collection time. This trigger keeps that honest
-- for every signed-in caller: an entry can never be dated in the
-- future, and anything claiming to be over 7 days old is dated
-- now instead. (The audit log always records the true arrival
-- time, so a late entry is visible as late.) Entries are never
-- refused over their date: a misdated record is better than a
-- deposit stuck on a phone.
create or replace function clamp_transaction_time()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is null then
    return NEW;  -- SQL editor / service role: migrations and repairs
  end if;
  if NEW.created_at is null
     or NEW.created_at > now()
     or NEW.created_at < now() - interval '7 days' then
    NEW.created_at := now();
  end if;
  return NEW;
end;
$$;

drop trigger if exists clamp_time_transactions on transactions;
create trigger clamp_time_transactions before insert on transactions
  for each row execute function clamp_transaction_time();

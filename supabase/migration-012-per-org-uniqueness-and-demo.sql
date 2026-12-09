-- ============================================================
-- Migration 012: Per-organization uniqueness, and a public demo
--
-- 1. Phone numbers, account numbers and staff IDs are unique
--    WITHIN an organization, not across the whole database.
--    Before this, a duplicate-key error told one union's admin
--    that a phone or account number existed in another union.
-- 2. One organization can be flagged as the public demo.
-- 3. Limits on what a demo visitor can do, enforced here in the
--    database (not only hidden on screen).
-- 4. Functions the server uses to reset and refill the demo.
--    These are the only code that can remove ledger rows, they
--    only ever touch the organization flagged is_demo, and they
--    can only be called with the service key or by the database
--    owner, never by a signed-in user.
--
-- Run in the Supabase SQL editor after migration 011.
-- Safe to re-run.
-- ============================================================

-- ── 1. Uniqueness per organization ───────────────────────────
-- The replacement indexes keep the old constraint names, so the
-- app's "already exists" messages keep matching.
alter table clients drop constraint if exists clients_phone_key;
create unique index if not exists clients_phone_key on clients (org_id, phone);

alter table clients drop constraint if exists clients_account_number_key;
create unique index if not exists clients_account_number_key on clients (org_id, account_number);

alter table bankers drop constraint if exists bankers_phone_key;
create unique index if not exists bankers_phone_key on bankers (org_id, phone);

alter table bankers drop constraint if exists bankers_employee_id_key;
create unique index if not exists bankers_employee_id_key on bankers (org_id, employee_id);

-- ── 2. The demo organization ─────────────────────────────────
alter table organizations add column if not exists is_demo boolean not null default false;

-- At most one demo organization, ever.
create unique index if not exists organizations_one_demo on organizations (is_demo) where is_demo;

-- Is the caller signed in to the demo organization?
create or replace function is_demo_org()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((select is_demo from organizations where id = my_org_id()), false);
$$;

-- Is the caller allowed to run demo maintenance? True for the
-- server's service key, and for the database owner working in the
-- SQL editor. False for every signed-in or anonymous API caller.
create or replace function is_demo_operator()
returns boolean
language sql stable
set search_path = public
as $$
  select coalesce(auth.role(), '') = 'service_role'
      or (auth.uid() is null and session_user = 'postgres');
$$;

create or replace function demo_org_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select id from organizations where is_demo;
$$;

-- ── 3. What a demo visitor may not do ────────────────────────
-- Applies only to signed-in callers acting inside the demo
-- organization. The server's own loading (section 4) and every
-- real organization are unaffected.
create or replace function demo_limits()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  n bigint;
begin
  if auth.uid() is null then
    return NEW;  -- server-side loading
  end if;
  if not coalesce((select is_demo from organizations where id = NEW.org_id), false) then
    return NEW;  -- a real organization
  end if;

  if TG_TABLE_NAME = 'bankers' then
    -- Insert or update: one visitor must not be able to rename or
    -- switch off the officers every other visitor relies on.
    raise exception 'Field officers cannot be added or changed in the demo';
  elsif TG_TABLE_NAME = 'clients' then
    select count(*) into n from clients where org_id = NEW.org_id;
    if n >= 1000 then
      raise exception 'The demo is limited to 1,000 members. It resets every night.';
    end if;
  elsif TG_TABLE_NAME = 'transactions' then
    select count(*) into n from transactions where org_id = NEW.org_id;
    if n >= 60000 then
      raise exception 'The demo ledger is full for today. It resets every night.';
    end if;
  elsif TG_TABLE_NAME = 'withdrawal_requests' then
    select count(*) into n from withdrawal_requests where org_id = NEW.org_id;
    if n >= 2000 then
      raise exception 'The demo has too many withdrawal requests for today. It resets every night.';
    end if;
  end if;
  return NEW;
end;
$$;

-- Named to sort after the stamp_org_* triggers, so org_id is set.
drop trigger if exists zz_demo_limits on bankers;
create trigger zz_demo_limits before insert or update on bankers
  for each row execute function demo_limits();
drop trigger if exists zz_demo_limits on clients;
create trigger zz_demo_limits before insert on clients
  for each row execute function demo_limits();
drop trigger if exists zz_demo_limits on transactions;
create trigger zz_demo_limits before insert on transactions
  for each row execute function demo_limits();
drop trigger if exists zz_demo_limits on withdrawal_requests;
create trigger zz_demo_limits before insert on withdrawal_requests
  for each row execute function demo_limits();

-- SMS settings: a demo visitor must not be able to store a key or
-- switch receipts on. (Otherwise as in migration 011.)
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
  if is_demo_org() then
    raise exception 'SMS receipts are switched off in the demo';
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

-- ── 4. Resetting and refilling the demo ──────────────────────
-- Today's seeded entries wait here until their time of day comes,
-- so the demo fills up through the day like a working union.
-- RLS is on with no policies: invisible through the API.
create table if not exists demo_pending (
  id uuid primary key,
  client_id uuid not null,
  banker_id uuid,
  amount numeric(12, 2) not null,
  type text not null,
  method text not null,
  notes text,
  reverses_id uuid,
  created_at timestamptz not null
);
alter table demo_pending enable row level security;

-- Wipe the demo organization (creating it on first use) and the
-- anonymous visitor logins left over from earlier days.
create or replace function demo_reset_start(p_name text default 'Demo Credit Union')
returns uuid
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid;
begin
  if not is_demo_operator() then
    raise exception 'Not allowed';
  end if;

  select id into v_org from organizations where is_demo;
  if v_org is null then
    -- Fixed id, shared with scripts/demo-data.mjs.
    insert into organizations (id, name, is_demo)
    values ('00000000-0000-4000-8000-00000000de30', p_name, true)
    on conflict (id) do update set is_demo = true
    returning id into v_org;
  end if;

  -- Only ever this one organization's rows.
  delete from demo_pending;
  delete from withdrawal_requests where org_id = v_org;
  delete from transactions where org_id = v_org;
  delete from accounts where org_id = v_org;
  delete from clients where org_id = v_org;
  delete from audit_log where org_id = v_org;
  delete from org_sms_config where org_id = v_org;

  -- Visitors from earlier days. Their profiles go with them
  -- (cascade). Only anonymous logins that belong to the demo;
  -- a real account can never match.
  delete from auth.users u
  using profiles p
  where p.id = u.id
    and p.org_id = v_org
    and u.is_anonymous
    and u.created_at < now() - interval '12 hours';

  return v_org;
end;
$$;

create or replace function demo_load_bankers(p_rows jsonb)
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid := demo_org_id();
  n integer;
begin
  if not is_demo_operator() then raise exception 'Not allowed'; end if;
  if v_org is null then raise exception 'No demo organization. Run demo_reset_start first.'; end if;

  -- Upserted so a visitor's link to an officer survives a reset.
  insert into bankers (id, full_name, phone, employee_id, org_id, is_active)
  select r.id, r.full_name, r.phone, r.employee_id, v_org, true
  from jsonb_to_recordset(p_rows) as r(id uuid, full_name text, phone text, employee_id text)
  on conflict (id) do update
    set full_name = excluded.full_name, phone = excluded.phone,
        employee_id = excluded.employee_id, is_active = true;
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function demo_load_clients(p_rows jsonb)
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid := demo_org_id();
  n integer;
begin
  if not is_demo_operator() then raise exception 'Not allowed'; end if;
  if v_org is null then raise exception 'No demo organization. Run demo_reset_start first.'; end if;

  insert into clients (id, full_name, phone, momo_number, account_number, address, org_id, assigned_banker_id, created_at)
  select r.id, r.full_name, r.phone, r.momo_number, r.account_number, r.address, v_org, r.assigned_banker_id, r.created_at
  from jsonb_to_recordset(p_rows) as r(
    id uuid, full_name text, phone text, momo_number text, account_number text,
    address text, assigned_banker_id uuid, created_at timestamptz
  );
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Ledger rows go in one at a time, in time order, exactly as real
-- entries arrive, so every balance rule sees the same state it
-- would in normal use. With p_pending they are parked in
-- demo_pending for demo_tick() to release.
create or replace function demo_load_transactions(p_rows jsonb, p_pending boolean default false)
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid := demo_org_id();
  r record;
  n integer := 0;
begin
  if not is_demo_operator() then raise exception 'Not allowed'; end if;
  if v_org is null then raise exception 'No demo organization. Run demo_reset_start first.'; end if;

  if p_pending then
    insert into demo_pending (id, client_id, banker_id, amount, type, method, notes, reverses_id, created_at)
    select x.id, x.client_id, x.banker_id, x.amount, x.type, x.method, x.notes, x.reverses_id, x.created_at
    from jsonb_to_recordset(p_rows) as x(
      id uuid, client_id uuid, banker_id uuid, amount numeric, type text, method text,
      notes text, reverses_id uuid, created_at timestamptz
    )
    on conflict (id) do nothing;
    get diagnostics n = row_count;
    return n;
  end if;

  for r in
    select * from jsonb_to_recordset(p_rows) as x(
      id uuid, client_id uuid, banker_id uuid, amount numeric, type text, method text,
      notes text, reverses_id uuid, created_at timestamptz
    )
    order by x.created_at
  loop
    insert into transactions (id, client_id, banker_id, org_id, amount, type, method, notes, reverses_id, created_at)
    values (r.id, r.client_id, r.banker_id, v_org, r.amount, r.type, r.method, r.notes, r.reverses_id, r.created_at);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Seeding is not something a person did: clear it from the audit log.
create or replace function demo_reset_finish()
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid := demo_org_id();
begin
  if not is_demo_operator() then raise exception 'Not allowed'; end if;
  if v_org is null then raise exception 'No demo organization'; end if;

  delete from audit_log where org_id = v_org;
  return jsonb_build_object(
    'members', (select count(*) from clients where org_id = v_org),
    'officers', (select count(*) from bankers where org_id = v_org),
    'ledger_entries', (select count(*) from transactions where org_id = v_org),
    'waiting_for_today', (select count(*) from demo_pending)
  );
end;
$$;

-- Release today's seeded entries whose time has come. An entry a
-- visitor's own actions have made impossible (for example a seeded
-- withdrawal after the visitor emptied that account) is dropped,
-- not forced.
create or replace function demo_tick()
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid := demo_org_id();
  r demo_pending%rowtype;
  n integer := 0;
begin
  if not is_demo_operator() then raise exception 'Not allowed'; end if;
  if v_org is null then return 0; end if;

  for r in select * from demo_pending where created_at <= now() order by created_at loop
    begin
      insert into transactions (id, client_id, banker_id, org_id, amount, type, method, notes, reverses_id, created_at)
      values (r.id, r.client_id, r.banker_id, v_org, r.amount, r.type, r.method, r.notes, r.reverses_id, r.created_at);
      n := n + 1;
    exception when others then
      null;
    end;
    delete from demo_pending where id = r.id;
  end loop;

  -- Released entries are part of the scenery, not a person's action.
  delete from audit_log where org_id = v_org and actor_id is null;
  return n;
end;
$$;

-- Put an anonymous visitor into the demo organization. Refuses
-- anything that is not an anonymous login, and never moves a
-- profile that belongs to a real organization.
create or replace function demo_join(p_user uuid, p_role text)
returns text
language plpgsql security definer
set search_path = public
as $$
declare
  v_org uuid := demo_org_id();
  v_role text := case when p_role = 'banker' then 'banker' else 'admin' end;
  v_banker uuid;
begin
  if not is_demo_operator() then raise exception 'Not allowed'; end if;
  if v_org is null then
    raise exception 'The demo has not been set up yet';
  end if;
  if not exists (select 1 from auth.users where id = p_user and is_anonymous) then
    raise exception 'Only anonymous visitors can join the demo';
  end if;
  if exists (select 1 from profiles where id = p_user and org_id <> v_org) then
    raise exception 'This account belongs to a real organization';
  end if;

  if v_role = 'banker' then
    select id into v_banker from bankers
    where org_id = v_org and is_active
    order by employee_id
    limit 1;
    if v_banker is null then
      raise exception 'The demo has no field officers yet';
    end if;
  end if;

  insert into profiles (id, role, org_id, full_name, banker_id)
  values (p_user, v_role, v_org, 'Demo visitor', v_banker)
  on conflict (id) do update
    set role = excluded.role, banker_id = excluded.banker_id;

  return v_role;
end;
$$;

-- Belt and braces: the functions above check the caller
-- themselves, and are also not executable by API roles at all.
revoke execute on function demo_reset_start(text) from public, anon, authenticated;
revoke execute on function demo_load_bankers(jsonb) from public, anon, authenticated;
revoke execute on function demo_load_clients(jsonb) from public, anon, authenticated;
revoke execute on function demo_load_transactions(jsonb, boolean) from public, anon, authenticated;
revoke execute on function demo_reset_finish() from public, anon, authenticated;
revoke execute on function demo_tick() from public, anon, authenticated;
revoke execute on function demo_join(uuid, text) from public, anon, authenticated;
grant execute on function demo_reset_start(text) to service_role;
grant execute on function demo_load_bankers(jsonb) to service_role;
grant execute on function demo_load_clients(jsonb) to service_role;
grant execute on function demo_load_transactions(jsonb, boolean) to service_role;
grant execute on function demo_reset_finish() to service_role;
grant execute on function demo_tick() to service_role;
grant execute on function demo_join(uuid, text) to service_role;

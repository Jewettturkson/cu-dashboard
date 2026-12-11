-- ============================================================
-- Migration 014: Say "mobile banker" in the demo's messages
--
-- The brand uses "mobile banker", not "field officer". Two
-- messages raised by the database still used the old term:
--   - demo_limits(): a demo visitor tries to add or change a banker
--   - demo_join():   the demo has no active bankers to link to
--
-- Both functions are otherwise exactly as in migration 012: only
-- the message text changes. Replacing a function keeps its
-- triggers and its grants, so nothing else needs re-running.
--
-- Run in the Supabase SQL editor after migration 013.
-- Safe to re-run.
-- ============================================================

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
    -- switch off the bankers every other visitor relies on.
    raise exception 'Mobile bankers cannot be added or changed in the demo';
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
      raise exception 'The demo has no mobile bankers yet';
    end if;
  end if;

  insert into profiles (id, role, org_id, full_name, banker_id)
  values (p_user, v_role, v_org, 'Demo visitor', v_banker)
  on conflict (id) do update
    set role = excluded.role, banker_id = excluded.banker_id;

  return v_role;
end;
$$;

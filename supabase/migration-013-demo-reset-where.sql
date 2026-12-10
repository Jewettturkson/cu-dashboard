-- ============================================================
-- Migration 013: Let the server reset the demo
--
-- Supabase loads the "safeupdate" extension for every API
-- connection, including the service key. It refuses any DELETE
-- without a WHERE clause, even inside a function. Migration 012's
-- demo_reset_start() cleared the demo_pending table with a bare
-- DELETE, so the reset worked from the SQL editor but failed when
-- the app called it ("DELETE requires a WHERE clause").
--
-- The only change is "where true" on that one statement.
--
-- Run in the Supabase SQL editor after migration 012.
-- Safe to re-run.
-- ============================================================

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
  delete from demo_pending where true;  -- see the note at the top of this file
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

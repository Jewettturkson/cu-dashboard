// Test database: a real Postgres (PGlite, in-process) loaded with
// supabase/schema.sql and every migration, in order. A few small
// stand-ins replace the parts of Supabase that live outside these
// files (the auth schema, the "authenticated" role, and pg_net).
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const SUPABASE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'supabase')

const SHIMS = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb not null default '{}',
    is_anonymous boolean not null default false,
    created_at timestamptz not null default now()
  );
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;

  -- pg_net stand-in: record what would have been sent.
  create schema net;
  create table net.sent (id bigserial primary key, url text, headers jsonb, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb) returns bigint
  language sql security definer as
    $$ insert into net.sent (url, headers, body) values (url, headers, body) returning id $$;
`

// What Supabase grants the logged-in role by default. Row-level
// security, not table grants, is what the app relies on.
const GRANTS = `
  grant usage on schema public, auth, net to anon, authenticated, service_role;
  grant all on all tables in schema public to service_role;
  grant all on all tables in schema public to authenticated;
  grant all on all sequences in schema public to authenticated;
`

export const ORG_A = '00000000-0000-0000-0000-000000000001' // seeded by migration 006
export const ORG_B = '00000000-0000-0000-0000-0000000000b0'

export const USERS = {
  adminA:  'a0000000-0000-0000-0000-000000000001',
  bankerA: 'a0000000-0000-0000-0000-000000000002', // Kofi
  bankerA2:'a0000000-0000-0000-0000-000000000003', // Ama
  adminB:  'b0000000-0000-0000-0000-000000000001',
}

export async function createTestDb() {
  const db = new PGlite()
  await db.exec(SHIMS)

  const files = [
    'schema.sql',
    ...readdirSync(SUPABASE_DIR).filter(f => f.startsWith('migration-')).sort(),
  ]
  for (const f of files) {
    const sql = readFileSync(path.join(SUPABASE_DIR, f), 'utf8')
      .replace(/create extension if not exists pg_net;/i, '') // replaced by the stand-in above
    try {
      await db.exec(sql)
    } catch (e) {
      throw new Error(`${f} failed to apply: ${e.message}`)
    }
  }
  await db.exec(GRANTS)

  // Org A = the seeded pilot union (2 bankers, 5 clients from schema.sql).
  // Org B = a second union, to prove the two cannot touch each other.
  await db.exec(`
    insert into organizations (id, name) values ('${ORG_B}', 'Other Union');

    insert into auth.users (id, email) values
      ('${USERS.adminA}', 'admin@a.test'), ('${USERS.bankerA}', 'kofi@a.test'),
      ('${USERS.bankerA2}', 'ama@a.test'), ('${USERS.adminB}', 'admin@b.test');

    insert into profiles (id, role, org_id, full_name, banker_id) values
      ('${USERS.adminA}', 'admin', '${ORG_A}', 'Admin A', null),
      ('${USERS.bankerA}', 'banker', '${ORG_A}', 'Kofi Mensah',
        (select id from bankers where employee_id = 'BNK-001')),
      ('${USERS.bankerA2}', 'banker', '${ORG_A}', 'Ama Serwaa',
        (select id from bankers where employee_id = 'BNK-002')),
      ('${USERS.adminB}', 'admin', '${ORG_B}', 'Admin B', null);

    insert into bankers (full_name, phone, employee_id, org_id)
      values ('Other Banker', '0244999999', 'BNK-B01', '${ORG_B}');
    insert into clients (full_name, phone, account_number, org_id)
      values ('Other Client', '0200999999', 'ACC-B001', '${ORG_B}');
  `)

  /** Run queries as a signed-in user, with row-level security applied. */
  async function as(userId, fn) {
    await db.exec(`
      select set_config('request.jwt.claim.sub', '${userId}', false);
      select set_config('request.jwt.claim.role', 'authenticated', false);
      set role authenticated;
    `)
    try {
      return await fn(db)
    } finally {
      await db.exec(`
        reset role;
        select set_config('request.jwt.claim.sub', '', false);
        select set_config('request.jwt.claim.role', '', false);
      `)
    }
  }

  /** Run queries the way the server does with the service key. */
  async function asService(fn) {
    await db.exec(`
      select set_config('request.jwt.claim.role', 'service_role', false);
      set role service_role;
    `)
    try {
      return await fn(db)
    } finally {
      await db.exec(`
        reset role;
        select set_config('request.jwt.claim.role', '', false);
      `)
    }
  }

  const one = async (sql, params) => (await db.query(sql, params)).rows[0]
  const id = async (table, col, val) => (await one(`select id from ${table} where ${col} = $1`, [val])).id
  const balance = async clientId =>
    Number((await one('select balance from accounts where client_id = $1', [clientId]))?.balance ?? 0)

  return { db, as, asService, one, id, balance }
}

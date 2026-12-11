// Migration 012: uniqueness per organization, and the public demo.
// The demo shares a database with real organizations, so most of
// these tests are about what a demo visitor must NOT be able to do.
import test, { before, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createTestDb, USERS, ORG_A, ORG_B } from './db.mjs'
import { buildDemoData, DEMO_ORG_ID } from '../scripts/demo-data.mjs'

const VISITOR_ADMIN = 'd0000000-0000-0000-0000-000000000001'
const VISITOR_BANKER = 'd0000000-0000-0000-0000-000000000002'
const OLD_VISITOR = 'd0000000-0000-0000-0000-000000000003'
const TODAY = '2026-12-09T12:00:00Z' // a Wednesday
const OPTS = { members: 40, days: 20, seed: 5, today: TODAY, planDays: 2 }

let t, data
const j = v => JSON.stringify(v)
const count = async (table, org) =>
  (await t.one(`select count(*)::int as n from ${table} where org_id = $1`, [org])).n

// The same sequence of calls lib/demo-server.ts makes with the service key.
const reset = () => t.asService(async db => {
  await db.query('select demo_reset_start()')
  await db.query('select demo_load_bankers($1::jsonb)', [j(data.bankers)])
  await db.query('select demo_load_clients($1::jsonb)', [j(data.clients)])
  await db.query('select demo_load_transactions($1::jsonb)', [j(data.transactions)])
  await db.query('select demo_load_transactions($1::jsonb, true)', [j(data.upcoming)])
  return (await db.query('select demo_reset_finish() as r')).rows[0].r
})

before(async () => {
  t = await createTestDb()
  data = buildDemoData(OPTS)
  await t.db.exec(`
    insert into auth.users (id, is_anonymous) values
      ('${VISITOR_ADMIN}', true), ('${VISITOR_BANKER}', true);
    insert into auth.users (id, is_anonymous, created_at) values
      ('${OLD_VISITOR}', true, now() - interval '2 days');
  `)
})

describe('uniqueness is per organization', () => {
  test('two unions can hold the same phone and account number', async () => {
    // 0200999999 / ACC-B001 already belong to a client of the other union
    await t.as(USERS.adminA, db => db.query(
      `insert into clients (full_name, phone, account_number) values ('Shared Number', '0200999999', 'ACC-B001')`))
    assert.equal(await count('clients', ORG_B), 1, 'the other union still has only its own client')
  })

  test('two unions can hold the same officer phone and staff ID', async () => {
    await t.as(USERS.adminA, db => db.query(
      `insert into bankers (full_name, phone, employee_id) values ('Shared Officer', '0244999999', 'BNK-B01')`))
  })

  test('a duplicate inside one union is still refused, under the same constraint names', async () => {
    await assert.rejects(t.as(USERS.adminA, db => db.query(
      `insert into clients (full_name, phone) values ('Dup', '0200999999')`)), /clients_phone_key/)
    await assert.rejects(t.as(USERS.adminA, db => db.query(
      `insert into clients (full_name, phone, account_number) values ('Dup', '0200999998', 'ACC-B001')`)), /clients_account_number_key/)
    await assert.rejects(t.as(USERS.adminA, db => db.query(
      `insert into bankers (full_name, phone) values ('Dup', '0244999999')`)), /bankers_phone_key/)
    await assert.rejects(t.as(USERS.adminA, db => db.query(
      `insert into bankers (full_name, phone, employee_id) values ('Dup', '0244999997', 'BNK-B01')`)), /bankers_employee_id_key/)
  })
})

describe('setting up the demo', () => {
  test('signed-in users cannot run demo maintenance, whatever their role', async () => {
    for (const sql of [
      'select demo_reset_start()', `select demo_load_bankers('[]')`, `select demo_load_clients('[]')`,
      `select demo_load_transactions('[]')`, 'select demo_reset_finish()', 'select demo_tick()',
      `select demo_join('${USERS.adminA}', 'admin')`,
    ]) {
      await assert.rejects(t.as(USERS.adminA, db => db.query(sql)), /permission denied|Not allowed/, sql)
    }
  })

  test('the server loads the demo, and no real union is touched', async () => {
    const before = [await count('clients', ORG_A), await count('transactions', ORG_A), await count('bankers', ORG_A)]
    const summary = await reset()
    assert.deepEqual(summary, {
      members: data.clients.length, officers: data.bankers.length,
      ledger_entries: data.transactions.length, waiting_for_today: data.upcoming.length,
    })
    assert.ok(data.upcoming.length > 0, 'there are planned deposits')
    assert.deepEqual(
      [await count('clients', ORG_A), await count('transactions', ORG_A), await count('bankers', ORG_A)], before)
    assert.equal((await t.one('select is_demo from organizations where id = $1', [DEMO_ORG_ID])).is_demo, true)
    assert.equal(await count('audit_log', DEMO_ORG_ID), 0, 'seeding leaves no audit trail')
  })

  test('balances match the generator after loading one row at a time', async () => {
    const rows = (await t.db.query(
      `select client_id, balance::float8 as balance from accounts where org_id = $1`, [DEMO_ORG_ID])).rows
    for (const r of rows) assert.equal(r.balance, data.balances.get(r.client_id) ?? 0)
  })

  test('there can only be one demo organization', async () => {
    await assert.rejects(t.db.query(`insert into organizations (name, is_demo) values ('Second demo', true)`),
      /organizations_one_demo/)
  })
})

describe('joining the demo', () => {
  test('an anonymous visitor becomes a demo manager or field officer', async () => {
    await t.asService(db => db.query(`select demo_join($1, 'admin')`, [VISITOR_ADMIN]))
    await t.asService(db => db.query(`select demo_join($1, 'banker')`, [VISITOR_BANKER]))
    const admin = await t.one('select role, org_id, banker_id from profiles where id = $1', [VISITOR_ADMIN])
    const banker = await t.one('select role, org_id, banker_id from profiles where id = $1', [VISITOR_BANKER])
    assert.deepEqual(admin, { role: 'admin', org_id: DEMO_ORG_ID, banker_id: null })
    assert.equal(banker.role, 'banker')
    assert.equal(banker.banker_id, data.bankers[0].id, 'linked to the first demo officer')
  })

  test('a real account can never be moved into the demo', async () => {
    await assert.rejects(t.asService(db => db.query(`select demo_join($1, 'admin')`, [USERS.bankerA])),
      /Only anonymous visitors/)
    assert.equal((await t.one('select org_id from profiles where id = $1', [USERS.bankerA])).org_id, ORG_A)
  })

  test('a visitor sees the demo union and nothing else', async () => {
    const seen = await t.as(VISITOR_ADMIN, db => db.query('select distinct org_id from clients'))
    assert.deepEqual(seen.rows.map(r => r.org_id), [DEMO_ORG_ID])
    const pending = await t.as(VISITOR_ADMIN, db => db.query('select count(*)::int as n from demo_pending'))
    assert.equal(pending.rows[0].n, 0, 'the waiting entries are invisible through the API')
  })
})

describe('what a demo visitor cannot do', () => {
  test('add, rename or switch off a field officer', async () => {
    await assert.rejects(t.as(VISITOR_ADMIN, db => db.query(
      `insert into bankers (full_name, phone) values ('Mallory', '0990009999')`)), /Mobile bankers cannot be added or changed in the demo/)
    await assert.rejects(t.as(VISITOR_ADMIN, db => db.query(
      `update bankers set is_active = false where id = $1`, [data.bankers[0].id])), /cannot be added or changed in the demo/)
  })

  test('store an SMS key or switch receipts on', async () => {
    await assert.rejects(t.as(VISITOR_ADMIN, db => db.query(
      `select save_sms_settings(true, 'DemoCU', 'some-key')`)), /switched off in the demo/)
    assert.equal((await t.one('select count(*)::int as n from org_sms_config where org_id = $1', [DEMO_ORG_ID])).n, 0)
  })

  test('run demo maintenance or change the demo flag', async () => {
    await assert.rejects(t.as(VISITOR_ADMIN, db => db.query('select demo_reset_start()')), /permission denied|Not allowed/)
    await t.as(VISITOR_ADMIN, db => db.query('update organizations set is_demo = false'))
    assert.equal((await t.one('select is_demo from organizations where id = $1', [DEMO_ORG_ID])).is_demo, true)
  })

  test('grow the demo without limit', async () => {
    // Pretend the demo is already at its member limit.
    await t.db.exec(`
      insert into clients (full_name, phone, org_id)
      select 'Filler ' || g, '0980' || lpad(g::text, 6, '0'), '${DEMO_ORG_ID}'
      from generate_series(1, 1000 - (select count(*)::int from clients where org_id = '${DEMO_ORG_ID}')) g`)
    await assert.rejects(t.as(VISITOR_ADMIN, db => db.query(
      `insert into clients (full_name, phone) values ('One Too Many', '0970000001')`)), /limited to 1,000 members/)
    await t.db.exec(`delete from clients where org_id = '${DEMO_ORG_ID}' and full_name like 'Filler %'`)
  })
})

describe('what a demo visitor can do', () => {
  test('the manager adds a member and corrects an entry; the officer takes a deposit', async () => {
    await t.as(VISITOR_ADMIN, db => db.query(
      `insert into clients (full_name, phone) values ('Visitor Made', '0970000002')`))

    const client = data.clients.find(c => c.assigned_banker_id === data.bankers[0].id)
    const before = await t.balance(client.id)
    const dep = await t.as(VISITOR_BANKER, db => db.query(
      `insert into transactions (client_id, banker_id, amount, type, method)
       values ($1, $2, 15, 'deposit', 'cash') returning id`, [client.id, data.bankers[0].id]))
    assert.equal(await t.balance(client.id), before + 15)

    await t.as(VISITOR_ADMIN, db => db.query(`select reverse_transaction($1, 'demo test')`, [dep.rows[0].id]))
    assert.equal(await t.balance(client.id), before)
  })

  test('real unions are not affected by the demo limits', async () => {
    await t.as(USERS.adminA, db => db.query(
      `insert into bankers (full_name, phone, employee_id) values ('New Officer', '0244000123', 'BNK-NEW')`))
    await t.as(USERS.adminA, db => db.query(`select save_sms_settings(false, 'PilotCU', null)`))
  })
})

describe("today's entries arrive through the day", () => {
  test('entries are released once their time has come, and only then', async () => {
    // Three entries are due; the rest are still in the future.
    await t.db.exec(`
      update demo_pending set created_at = now() + interval '1 hour';
      update demo_pending set created_at = now() - interval '1 minute'
        where id in (select id from demo_pending order by id limit 3);`)
    const ledger = await count('transactions', DEMO_ORG_ID)
    const released = (await t.asService(db => db.query('select demo_tick() as n'))).rows[0].n
    assert.equal(released, 3)
    assert.equal(await count('transactions', DEMO_ORG_ID), ledger + 3)

    // Make everything due, and one entry impossible (its member is gone).
    await t.db.exec(`update demo_pending set created_at = now() - interval '1 minute'`)
    const waiting = (await t.one('select count(*)::int as n from demo_pending')).n
    assert.ok(waiting > 1, 'some entries are still waiting')
    await t.db.exec(`update demo_pending set client_id = '${VISITOR_ADMIN}' where id = (select id from demo_pending limit 1)`)
    const n = (await t.asService(db => db.query('select demo_tick() as n'))).rows[0].n
    assert.equal(n, waiting - 1, 'the impossible entry is dropped, the rest go in')
    assert.equal((await t.one('select count(*)::int as n from demo_pending')).n, 0)
  })
})

describe('the nightly reset', () => {
  test("wipes visitors' changes, removes old visitor logins, keeps everything real", async () => {
    await t.asService(db => db.query(`select demo_join($1, 'admin')`, [OLD_VISITOR]))
    const realBefore = [await count('clients', ORG_A), await count('transactions', ORG_A), await count('profiles', ORG_A)]

    const summary = await reset()
    assert.equal(summary.members, data.clients.length, 'the member a visitor added is gone')
    assert.equal(summary.ledger_entries, data.transactions.length)

    const users = (await t.db.query('select id from auth.users where is_anonymous order by id')).rows.map(r => r.id)
    assert.deepEqual(users, [VISITOR_ADMIN, VISITOR_BANKER], "yesterday's visitor is removed, today's stay signed in")
    assert.equal((await t.one('select count(*)::int as n from profiles where id = $1', [OLD_VISITOR])).n, 0)
    assert.equal((await t.one('select count(*)::int as n from auth.users where not is_anonymous')).n, 4)
    assert.deepEqual(
      [await count('clients', ORG_A), await count('transactions', ORG_A), await count('profiles', ORG_A)], realBefore)

    // Today's visitor can carry on working after the reset.
    const client = data.clients.find(c => c.assigned_banker_id === data.bankers[0].id)
    await t.as(VISITOR_BANKER, db => db.query(
      `insert into transactions (client_id, banker_id, amount, type, method) values ($1, $2, 5, 'deposit', 'cash')`,
      [client.id, data.bankers[0].id]))
  })
})

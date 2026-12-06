// Tests for the rules that protect members' money. They run the
// real SQL (schema + every migration) and act as real signed-in
// users, so row-level security is part of what is being tested.
import test, { before, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createTestDb, USERS, ORG_A } from './db.mjs'

let t, kofi, ama, abena, kwame, akua, yaw, otherClient

const deposit = (who, clientId, bankerId, amount, method = 'cash') =>
  t.as(who, db => db.query(
    `insert into transactions (client_id, banker_id, amount, type, method)
     values ($1, $2, $3, 'deposit', $4) returning id`,
    [clientId, bankerId, amount, method]
  )).then(r => r.rows[0].id)

before(async () => {
  t = await createTestDb()
  kofi = await t.id('bankers', 'employee_id', 'BNK-001')
  ama = await t.id('bankers', 'employee_id', 'BNK-002')
  abena = await t.id('clients', 'account_number', 'ACC-0001')
  kwame = await t.id('clients', 'account_number', 'ACC-0002')
  akua = await t.id('clients', 'account_number', 'ACC-0003')
  yaw = await t.id('clients', 'account_number', 'ACC-0004')
  otherClient = await t.id('clients', 'account_number', 'ACC-B001')
})

describe('deposits and balances', () => {
  test('a banker deposit raises the balance', async () => {
    await deposit(USERS.bankerA, abena, kofi, 50)
    await deposit(USERS.bankerA, abena, kofi, 25.5)
    assert.equal(await t.balance(abena), 75.5)
  })

  test('a banker cannot record a deposit under another banker\'s name', async () => {
    await assert.rejects(deposit(USERS.bankerA, abena, ama, 10), /row-level security/)
  })

  test('a banker cannot write a withdrawal straight into the ledger', async () => {
    await assert.rejects(
      t.as(USERS.bankerA, db => db.query(
        `insert into transactions (client_id, banker_id, amount, type, method)
         values ($1, $2, 10, 'withdrawal', 'cash')`, [abena, kofi])),
      /row-level security/
    )
  })

  test('a banker cannot read balances or other bankers\' entries', async () => {
    await deposit(USERS.bankerA2, kwame, ama, 40)
    const seen = await t.as(USERS.bankerA, async db => ({
      accounts: (await db.query('select * from accounts')).rows.length,
      foreign: (await db.query('select * from transactions where banker_id = $1', [ama])).rows.length,
    }))
    assert.deepEqual(seen, { accounts: 0, foreign: 0 })
  })

  test('ledger entries cannot be edited or deleted, even by an admin', async () => {
    const before = await t.one('select count(*)::int as n, sum(amount) as s from transactions')
    await t.as(USERS.adminA, async db => {
      await db.query('update transactions set amount = 1')
      await db.query('delete from transactions')
    })
    const after = await t.one('select count(*)::int as n, sum(amount) as s from transactions')
    assert.deepEqual(after, before)
  })
})

describe('entry dates', () => {
  const dated = (who, when) => t.as(who, db => db.query(
    `insert into transactions (client_id, banker_id, amount, type, method, created_at)
     values ($1, $2, 1, 'deposit', 'cash', ${when}) returning created_at, now() as now`, [kwame, ama]))
    .then(r => r.rows[0])

  test('an offline deposit keeps the time it was collected', async () => {
    const row = await dated(USERS.bankerA2, `now() - interval '20 hours'`)
    const hoursAgo = (row.now - row.created_at) / 3_600_000
    assert.ok(Math.abs(hoursAgo - 20) < 0.01)
  })

  test('an entry cannot be dated in the future or more than 7 days back', async () => {
    const future = await dated(USERS.bankerA2, `now() + interval '2 days'`)
    assert.equal(+future.created_at, +future.now)
    const old = await dated(USERS.bankerA2, `now() - interval '30 days'`)
    assert.equal(+old.created_at, +old.now)
  })
})

describe('withdrawals', () => {
  test('money leaves only when an admin approves', async () => {
    const start = await t.balance(abena)
    const req = await t.as(USERS.bankerA, db => db.query(
      `insert into withdrawal_requests (client_id, banker_id, amount, method)
       values ($1, $2, 20, 'cash') returning id`, [abena, kofi]))
    assert.equal(await t.balance(abena), start, 'a request alone must not move money')

    await assert.rejects(
      t.as(USERS.bankerA, db => db.query('select approve_withdrawal($1)', [req.rows[0].id])),
      /Only admins/
    )
    await t.as(USERS.adminA, db => db.query('select approve_withdrawal($1)', [req.rows[0].id]))
    assert.equal(await t.balance(abena), start - 20)

    await assert.rejects(
      t.as(USERS.adminA, db => db.query('select approve_withdrawal($1)', [req.rows[0].id])),
      /already approved/
    )
  })

  test('a request larger than the balance is refused', async () => {
    await assert.rejects(
      t.as(USERS.bankerA, db => db.query(
        `insert into withdrawal_requests (client_id, banker_id, amount, method)
         values ($1, $2, 100000, 'cash')`, [abena, kofi])),
      /Insufficient balance/
    )
  })
})

describe('corrections (reversal entries)', () => {
  test('reversing a deposit takes the money back out and keeps both entries', async () => {
    const start = await t.balance(akua)
    const wrong = await deposit(USERS.bankerA, akua, kofi, 500)
    assert.equal(await t.balance(akua), start + 500)

    await t.as(USERS.adminA, db =>
      db.query('select reverse_transaction($1, $2)', [wrong, 'typed 500 instead of 50']))
    assert.equal(await t.balance(akua), start)

    const rows = (await t.db.query(
      'select type, amount, banker_id, notes from transactions where id = $1 or reverses_id = $1 order by created_at',
      [wrong])).rows
    assert.equal(rows.length, 2, 'the original entry is still there')
    const reversal = rows.find(r => r.type === 'reversal')
    assert.equal(Number(reversal.amount), 500)
    assert.equal(reversal.banker_id, kofi)
    assert.match(reversal.notes, /typed 500 instead of 50/)
  })

  test('an entry can be reversed only once', async () => {
    const d = await deposit(USERS.bankerA, akua, kofi, 30)
    await t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [d, 'duplicate']))
    await assert.rejects(
      t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [d, 'again'])),
      /already been reversed/
    )
  })

  test('a banker cannot reverse anything', async () => {
    const d = await deposit(USERS.bankerA, akua, kofi, 30)
    await assert.rejects(
      t.as(USERS.bankerA, db => db.query('select reverse_transaction($1, $2)', [d, 'oops'])),
      /Only admins/
    )
    await assert.rejects(
      t.as(USERS.bankerA, db => db.query(
        `insert into transactions (client_id, banker_id, amount, type, method, notes, reverses_id)
         values ($1, $2, 30, 'reversal', 'cash', 'oops', $3)`, [akua, kofi, d])),
      /row-level security/
    )
  })

  test('a reason is required', async () => {
    const d = await deposit(USERS.bankerA, akua, kofi, 30)
    await assert.rejects(
      t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [d, '   '])),
      /reason is required/
    )
  })

  test('a reversal cannot itself be reversed', async () => {
    const d = await deposit(USERS.bankerA, akua, kofi, 30)
    const rev = await t.as(USERS.adminA, db =>
      db.query('select reverse_transaction($1, $2) as id', [d, 'mistake']))
    await assert.rejects(
      t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [rev.rows[0].id, 'undo'])),
      /cannot itself be reversed/
    )
  })

  test('a hand-written reversal that does not match its original is refused', async () => {
    const d = await deposit(USERS.bankerA, akua, kofi, 30)
    await assert.rejects(
      t.as(USERS.adminA, db => db.query(
        `insert into transactions (client_id, banker_id, amount, type, method, notes, reverses_id)
         values ($1, $2, 3000, 'reversal', 'cash', 'bigger than the original', $3)`, [akua, kofi, d])),
      /must match the original/
    )
    await assert.rejects(
      t.as(USERS.adminA, db => db.query(
        `insert into transactions (client_id, banker_id, amount, type, method, notes)
         values ($1, $2, 30, 'reversal', 'cash', 'points at nothing')`, [akua, kofi])),
      /not found|transactions_reversal_link/
    )
  })

  test('a deposit cannot be reversed once the money has been withdrawn', async () => {
    const start = await t.balance(yaw)
    const d = await deposit(USERS.bankerA, yaw, kofi, 100)
    const req = await t.as(USERS.adminA, db => db.query(
      `insert into withdrawal_requests (client_id, amount, method)
       values ($1, $2, 'cash') returning id`, [yaw, start + 80]))
    await t.as(USERS.adminA, db => db.query('select approve_withdrawal($1)', [req.rows[0].id]))

    await assert.rejects(
      t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [d, 'wrong client'])),
      /Cannot reverse/
    )
    assert.equal(await t.balance(yaw), 20, 'the balance is untouched by the refused correction')
  })

  test('reversing a withdrawal puts the money back', async () => {
    const start = await t.balance(yaw)
    const req = await t.as(USERS.adminA, db => db.query(
      `insert into withdrawal_requests (client_id, amount, method)
       values ($1, 15, 'cash') returning id`, [yaw]))
    await t.as(USERS.adminA, db => db.query('select approve_withdrawal($1)', [req.rows[0].id]))
    assert.equal(await t.balance(yaw), start - 15)

    const txn = (await t.one('select transaction_id from withdrawal_requests where id = $1', [req.rows[0].id]))
      .transaction_id
    await t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [txn, 'paid to wrong person']))
    assert.equal(await t.balance(yaw), start)
  })

  test('every balance equals the sum of its ledger entries', async () => {
    const drift = (await t.db.query(`
      select a.client_id
      from accounts a
      join lateral (
        select coalesce(sum(case
          when x.type in ('deposit', 'opening') then x.amount
          when x.type = 'withdrawal' then -x.amount
          when x.type = 'reversal' and o.type = 'withdrawal' then x.amount
          else -x.amount end), 0) as total
        from transactions x
        left join transactions o on o.id = x.reverses_id
        where x.client_id = a.client_id
      ) l on true
      where a.balance <> l.total`)).rows
    assert.deepEqual(drift, [])
  })
})

describe('reports', () => {
  test('totals are correct past 1,000 entries and ignore reversed ones', async () => {
    const from = '2031-03-10T00:00:00Z' // a day of its own, away from the other tests
    await t.db.query(`
      insert into transactions (client_id, banker_id, org_id, amount, type, method, created_at)
      select $1, $2, $3, 2, 'deposit', case when g % 5 = 0 then 'momo' else 'cash' end,
             $4::timestamptz + (g || ' seconds')::interval
      from generate_series(1, 1500) g`, [kwame, ama, ORG_A, from])

    const wrong = (await t.one(
      `select id from transactions where created_at = $1::timestamptz + interval '1 second'`, [from])).id
    await t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [wrong, 'entered twice']))

    const { total } = await t.as(USERS.adminA, db => db.query(
      `select deposit_total($1::timestamptz, $1::timestamptz + interval '1 day') as total`, [from]
    )).then(r => r.rows[0])
    assert.equal(Number(total), 1499 * 2)

    const rows = await t.as(USERS.adminA, db =>
      db.query(`select * from daily_reconciliation('2031-03-10')`)).then(r => r.rows)
    assert.equal(rows.length, 1)
    const r = rows[0]
    assert.equal(r.banker_name, 'Ama Serwaa')
    assert.equal(Number(r.cash_in), 1199 * 2)   // 1,200 cash entries, one reversed
    assert.equal(Number(r.momo_in), 300 * 2)
    assert.equal(Number(r.txn_count), 1499)
    assert.equal(Number(r.reversed_count), 1)
    assert.equal(Number(r.reversed_amount), 2)
  })

  test('a correction made later still repairs the original day\'s report', async () => {
    await t.db.query(`
      insert into transactions (client_id, banker_id, org_id, amount, type, method, created_at)
      values ($1, $2, $3, 900, 'deposit', 'cash', '2031-04-01T15:00:00Z')`, [kwame, ama, ORG_A])
    const wrong = (await t.one(`select id from transactions where created_at = '2031-04-01T15:00:00Z'`)).id
    await t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [wrong, 'should be 90']))

    const rows = await t.as(USERS.adminA, db =>
      db.query(`select * from daily_reconciliation('2031-04-01')`)).then(r => r.rows)
    assert.equal(Number(rows[0].cash_in), 0)
    assert.equal(Number(rows[0].reversed_amount), 900)
  })

  test('a banker only ever gets their own figures', async () => {
    const rows = await t.as(USERS.bankerA, db => db.query('select * from banker_stats()')).then(r => r.rows)
    assert.deepEqual(rows.map(r => r.banker_id), [kofi])
  })
})

describe('banker assignment and the daily route', () => {
  test('an admin assigns clients; a banker cannot', async () => {
    await t.as(USERS.adminA, db => db.query(
      'update clients set assigned_banker_id = $1 where id = any($2)', [kofi, [abena, akua]]))
    await t.as(USERS.bankerA, db => db.query(
      'update clients set assigned_banker_id = $1 where id = $2', [kofi, kwame]))
    const kwameRow = await t.one('select assigned_banker_id from clients where id = $1', [kwame])
    assert.equal(kwameRow.assigned_banker_id, null)
  })

  test('a client cannot be assigned to another union\'s banker', async () => {
    const foreign = await t.id('bankers', 'employee_id', 'BNK-B01')
    await assert.rejects(
      t.db.query('update clients set assigned_banker_id = $1 where id = $2', [foreign, abena]),
      /different organization/
    )
  })

  test('collected-today ticks off a client whoever took the deposit, and hides the rest', async () => {
    // Ama collects from Abena (on Kofi's route) and from Kwame (not on it).
    await deposit(USERS.bankerA2, abena, ama, 5)
    await deposit(USERS.bankerA2, kwame, ama, 5)

    const kofiSees = await t.as(USERS.bankerA, db => db.query('select collected_today() as id'))
      .then(r => r.rows.map(x => x.id))
    assert.ok(kofiSees.includes(abena), 'assigned client collected by someone else is ticked')
    assert.ok(!kofiSees.includes(kwame), 'unassigned client collected by someone else is not revealed')

    const adminSees = await t.as(USERS.adminA, db => db.query('select collected_today() as id'))
      .then(r => r.rows.map(x => x.id))
    assert.ok(adminSees.includes(kwame))
  })

  test('a reversed deposit no longer counts as collected', async () => {
    const fresh = (await t.as(USERS.adminA, db => db.query(
      `insert into clients (full_name, phone, account_number, assigned_banker_id)
       values ('Esi Owusu', '0200000077', 'ACC-0077', $1) returning id`, [kofi]))).rows[0].id
    const route = () => t.as(USERS.bankerA, db => db.query('select collected_today() as id'))
      .then(r => r.rows.map(x => x.id))

    assert.ok(!(await route()).includes(fresh))
    const d = await deposit(USERS.bankerA, fresh, kofi, 7)
    assert.ok((await route()).includes(fresh))
    await t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [d, 'wrong client']))
    assert.ok(!(await route()).includes(fresh))
  })
})

describe('SMS receipts', () => {
  test('nothing is sent until receipts are switched on', async () => {
    await t.db.query('delete from net.sent')
    await deposit(USERS.bankerA, abena, kofi, 10)
    assert.equal((await t.one('select count(*)::int as n from net.sent')).n, 0)
  })

  test('receipts cannot be switched on without an API key', async () => {
    await assert.rejects(
      t.as(USERS.adminA, db => db.query(`select save_sms_settings(true, 'PilotCU')`)),
      /API key/
    )
    const s = await t.as(USERS.adminA, db => db.query('select * from get_sms_settings()')).then(r => r.rows[0])
    assert.equal(s.enabled, false, 'the refused change left nothing behind')
  })

  test('only an admin can change settings, and the key is never readable', async () => {
    await assert.rejects(
      t.as(USERS.bankerA, db => db.query(`select save_sms_settings(true, 'PilotCU', 'secret-key')`)),
      /Only admins/
    )
    await t.as(USERS.adminA, db => db.query(`select save_sms_settings(true, 'PilotCU', 'secret-key')`))

    const s = await t.as(USERS.adminA, db => db.query('select * from get_sms_settings()')).then(r => r.rows[0])
    assert.deepEqual(s, { enabled: true, sender_id: 'PilotCU', has_key: true })

    const direct = await t.as(USERS.adminA, db => db.query('select * from org_sms_config')).then(r => r.rows)
    assert.deepEqual(direct, [], 'the table itself stays closed, even to admins')

    const audit = await t.one(`select details from audit_log where action = 'settings.sms' order by created_at desc limit 1`)
    assert.ok(!JSON.stringify(audit.details).includes('secret-key'), 'the key is not written to the audit log')
  })

  test('saving again without a key keeps the saved key', async () => {
    await t.as(USERS.adminA, db => db.query(`select save_sms_settings(true, 'Pilot CU')`))
    const row = await t.one('select api_key, sender_id from org_sms_config where org_id = $1', [ORG_A])
    assert.deepEqual(row, { api_key: 'secret-key', sender_id: 'Pilot CU' })
  })

  test('a sender name longer than 11 characters is refused', async () => {
    await assert.rejects(
      t.as(USERS.adminA, db => db.query(`select save_sms_settings(true, 'Pilot Credit Union')`)),
      /1 to 11/
    )
  })

  test('a deposit sends the client a receipt with the new balance', async () => {
    await t.db.query('delete from net.sent')
    await deposit(USERS.bankerA, abena, kofi, 12)
    const sent = await t.one('select url, headers, body from net.sent')
    assert.equal(sent.url, 'https://sms.arkesel.com/api/v2/sms/send')
    assert.equal(sent.headers['api-key'], 'secret-key')
    assert.equal(sent.body.sender, 'Pilot CU')
    assert.deepEqual(sent.body.recipients, ['233200000001'])
    const bal = (await t.balance(abena)).toFixed(2)
    assert.equal(sent.body.message, `Deposit of GHS 12.00 received. New balance: GHS ${bal}. - Pilot Credit Union`)
  })

  test('a correction sends the client a receipt too', async () => {
    const d = await deposit(USERS.bankerA, abena, kofi, 33)
    await t.db.query('delete from net.sent')
    await t.as(USERS.adminA, db => db.query('select reverse_transaction($1, $2)', [d, 'wrong amount']))
    const sent = await t.one('select body from net.sent')
    assert.match(sent.body.message, /^Correction: a deposit of GHS 33\.00 on your account was reversed\. New balance: GHS /)
  })
})

describe('two unions on one database', () => {
  test('one union\'s admin cannot see or correct the other\'s entries', async () => {
    const d = await deposit(USERS.bankerA, abena, kofi, 9)
    const seen = await t.as(USERS.adminB, db => db.query('select id from transactions')).then(r => r.rows)
    assert.deepEqual(seen, [])
    await assert.rejects(
      t.as(USERS.adminB, db => db.query('select reverse_transaction($1, $2)', [d, 'not mine'])),
      /Entry not found/
    )
  })

  test('a deposit cannot be recorded against another union\'s client', async () => {
    await assert.rejects(deposit(USERS.bankerA, otherClient, kofi, 5), /different organization/)
  })

  test('each admin gets only their own union\'s reports and settings', async () => {
    const stats = await t.as(USERS.adminB, db => db.query('select * from banker_stats()')).then(r => r.rows)
    assert.deepEqual(stats, [])
    const sms = await t.as(USERS.adminB, db => db.query('select * from get_sms_settings()')).then(r => r.rows[0])
    assert.deepEqual(sms, { enabled: false, sender_id: 'CUDash', has_key: false })
  })
})

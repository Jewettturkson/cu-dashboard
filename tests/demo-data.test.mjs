// The demo data has to survive the same database rules as real data:
// it is loaded through the real schema and triggers, then checked.
import test, { before, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createTestDb, ORG_A } from './db.mjs'
import { buildDemoData, demoDataSql, DEMO_ORG_ID, ANOMALY_EMPLOYEE_ID } from '../scripts/demo-data.mjs'

const OPTS = { members: 250, days: 60, seed: 3, today: '2026-11-30T12:00:00Z' }
let t, data, sql

before(async () => {
  t = await createTestDb()
  data = buildDemoData(OPTS)
  sql = demoDataSql(data)
  await t.db.exec(sql)
})

describe('demo data generator', () => {
  test('the same seed and date give exactly the same data', () => {
    assert.equal(demoDataSql(buildDemoData(OPTS)), sql)
    assert.notEqual(demoDataSql(buildDemoData({ ...OPTS, seed: 4 })), sql)
  })

  test('every row loads through the real schema and triggers', async () => {
    const n = await t.one(
      `select (select count(*)::int from clients where org_id = $1) as clients,
              (select count(*)::int from bankers where org_id = $1) as bankers,
              (select count(*)::int from transactions where org_id = $1) as txns`, [DEMO_ORG_ID])
    assert.deepEqual(n, { clients: data.clients.length, bankers: data.bankers.length, txns: data.transactions.length })
    assert.ok(n.txns > 3000, 'enough history to be worth looking at')
  })

  test('every balance equals the sum of its ledger entries, and none is negative', async () => {
    const bad = (await t.db.query(`
      select a.client_id
      from accounts a
      join lateral (
        select coalesce(sum(case
          when x.type in ('deposit', 'opening') then x.amount
          when x.type = 'withdrawal' then -x.amount
          when x.type = 'reversal' and o.type = 'withdrawal' then x.amount
          else -x.amount end), 0) as total
        from transactions x left join transactions o on o.id = x.reverses_id
        where x.client_id = a.client_id
      ) l on true
      where a.org_id = $1 and (a.balance <> l.total or a.balance < 0)`, [DEMO_ORG_ID])).rows
    assert.deepEqual(bad, [])

    // And the generator's own running balances agree with the database's.
    const rows = (await t.db.query('select client_id, balance from accounts where org_id = $1', [DEMO_ORG_ID])).rows
    for (const r of rows) assert.equal(Number(r.balance), data.balances.get(r.client_id))
  })

  test('it stays inside the demo organization', async () => {
    const other = await t.one(
      `select (select count(*)::int from clients where org_id = $1) as clients,
              (select count(*)::int from transactions where org_id = $1) as txns`, [ORG_A])
    assert.deepEqual(other, { clients: 5, txns: 0 }, 'the pilot union is untouched')
  })

  test('nothing in it can be mistaken for a real member', () => {
    for (const c of data.clients) {
      assert.match(c.phone, /^099\d{7}$/)
      assert.match(c.account_number, /^DEMO-\d{4}$/)
    }
    for (const b of data.bankers) assert.match(b.employee_id, /^DEMO-B\d{2}$/)
  })

  test('loading it again replaces the data instead of doubling it', async () => {
    await t.db.exec(sql)
    const n = await t.one('select count(*)::int as txns from transactions where org_id = $1', [DEMO_ORG_ID])
    assert.equal(n.txns, data.transactions.length)
  })

  test('there is no collection on Sundays and nothing dated today or later', () => {
    const todayStart = Date.parse('2026-11-30T00:00:00Z')
    for (const x of data.transactions) {
      const at = new Date(x.created_at)
      if (x.type === 'deposit') assert.notEqual(at.getUTCDay(), 0)
      assert.ok(at.getTime() < todayStart + 86_400_000)
    }
  })

  test('the patterns later features must find are really there', () => {
    const byHabit = kind => new Set(data.clients.filter(c => c.habit === kind).map(c => c.id))
    const cutoff = Date.parse('2026-11-30T00:00:00Z') - 14 * 86_400_000
    const recentRate = ids => {
      const recent = new Set(data.transactions
        .filter(x => x.type === 'deposit' && ids.has(x.client_id) && Date.parse(x.created_at) >= cutoff)
        .map(x => x.client_id))
      return recent.size / ids.size
    }
    // Members who have gone quiet: lapsed ones not at all, daily savers nearly always.
    assert.equal(recentRate(byHabit('lapsed')), 0)
    assert.ok(recentRate(byHabit('daily')) > 0.95)

    // One officer is corrected far more often than the rest.
    const anomaly = data.bankers.find(b => b.employee_id === ANOMALY_EMPLOYEE_ID)
    const rate = id => {
      const mine = data.transactions.filter(x => x.banker_id === id)
      return mine.filter(x => x.type === 'reversal').length / mine.filter(x => x.type === 'deposit').length
    }
    const others = data.bankers.filter(b => b !== anomaly).map(b => rate(b.id))
    assert.ok(rate(anomaly.id) > 3 * Math.max(...others), 'the anomaly officer stands out')
  })

  test('reports work on it at full size', async () => {
    const { total } = await t.one(
      `select count(*)::int as total from daily_reconciliation('2026-11-28')`)
    assert.ok(total >= data.bankers.length, 'every officer collected on a Saturday')
    const stats = (await t.db.query('select * from banker_stats()')).rows
    const demoIds = new Set(data.bankers.map(b => b.id))
    assert.equal(stats.filter(s => demoIds.has(s.banker_id)).length, data.bankers.length)
  })
})

describe('planned days for the hosted demo', () => {
  // A Sunday, just after midnight in Ghana: the worst moment for an empty dashboard.
  const SUNDAY = '2026-12-13T00:40:00Z'
  const plan = buildDemoData({ members: 250, days: 30, seed: 7, today: SUNDAY, planDays: 2 })

  test('planning ahead is off by default', () => {
    assert.deepEqual(data.upcoming, [])
  })

  test('history still ends yesterday, and planned rows are deposits only', () => {
    assert.ok(plan.transactions.every(t => t.created_at < '2026-12-13T00:00:00.000Z'))
    assert.ok(plan.upcoming.every(t => t.type === 'deposit' && t.created_at >= '2026-12-13T00:00:00.000Z'))
  })

  test('both planned days have deposits around the clock, even on a Sunday', () => {
    for (const day of ['2026-12-13', '2026-12-14']) {
      const hours = new Set(plan.upcoming.filter(t => t.created_at.startsWith(day)).map(t => t.created_at.slice(11, 13)))
      assert.ok(hours.size >= 20, `${day}: deposits in ${hours.size} of 24 hours`)
    }
  })

  test('forty minutes into the day, something has already been collected', () => {
    const due = plan.upcoming.filter(t => t.created_at <= SUNDAY)
    assert.ok(due.length >= 1, `${due.length} deposits due by 00:40`)
  })
})

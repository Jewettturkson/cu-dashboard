// Demo data generator: a believable credit union, built from a seed.
//
// Produces SQL for one self-contained "Demo Credit Union" organization:
// field officers, members with different saving habits, and months of
// deposits, withdrawals and corrections. The same seed and date always
// give the same data, so the demo and the tests are repeatable.
//
// Nothing here is real. Names are drawn at random from common Ghanaian
// names, phone numbers use the prefix 099 (not a Ghanaian network), and
// account and staff numbers start with DEMO-, so demo rows can never be
// mistaken for, or collide with, a real member's.
//
// The data is shaped on purpose, because later features need something
// to find:
//   - "drifting" members save less and less often toward the end
//   - "lapsed" members stopped altogether a month or more ago
//   - one officer (DEMO-B05) logs most deposits in a burst at the end
//     of the day and has far more corrections than the others

export const DEMO_ORG_ID = '00000000-0000-4000-8000-00000000de30'
export const DEMO_ORG_NAME = 'Demo Credit Union'
export const ANOMALY_EMPLOYEE_ID = 'DEMO-B05'

const DAY_MS = 86_400_000

// Small seeded random number generator (mulberry32): deterministic,
// and good enough for making up savings habits.
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FIRST_NAMES = [
  'Kofi', 'Kwame', 'Kwabena', 'Kwaku', 'Yaw', 'Kwasi', 'Kojo', 'Kwadwo', 'Fiifi', 'Ebo',
  'Ama', 'Abena', 'Akua', 'Yaa', 'Afia', 'Akosua', 'Adwoa', 'Esi', 'Efua', 'Araba',
  'Nana', 'Kwesi', 'Mensah', 'Serwaa', 'Adjoa', 'Afua', 'Maame', 'Ekow', 'Paa', 'Naa',
]
const LAST_NAMES = [
  'Mensah', 'Owusu', 'Boateng', 'Asante', 'Osei', 'Appiah', 'Agyeman', 'Darko', 'Frimpong', 'Amoah',
  'Addo', 'Antwi', 'Bonsu', 'Acheampong', 'Opoku', 'Ofori', 'Sarpong', 'Yeboah', 'Asamoah', 'Gyamfi',
  'Tetteh', 'Quaye', 'Lamptey', 'Nkrumah', 'Danso', 'Adjei', 'Kyei', 'Amponsah', 'Baah', 'Ansah',
]
const PLACES = [
  'Kejetia Market', 'Adum', 'Bantama', 'Asafo Market', 'Suame Magazine', 'Tafo',
  'Kwadaso', 'Atonsu', 'Ayigya', 'Krofrom', 'Asokwa', 'Abrepo Junction',
]

// How often each kind of member saves, and roughly how much.
const HABITS = [
  { kind: 'daily',    share: 0.45, chance: 0.85, amounts: [5, 10, 10, 20, 20, 30, 50] },
  { kind: 'frequent', share: 0.30, chance: 0.45, amounts: [10, 20, 20, 30, 50] },
  { kind: 'weekly',   share: 0.15, chance: 0.9,  amounts: [50, 100, 100, 150, 200] }, // one market day a week
  { kind: 'drifting', share: 0.07, chance: 0.85, amounts: [5, 10, 20, 20] },
  { kind: 'lapsed',   share: 0.03, chance: 0.8,  amounts: [10, 20, 30] },
]

/**
 * Build the demo union in memory.
 * @param {object} opts
 * @param {number} [opts.members]  how many members (default 300)
 * @param {number} [opts.days]     how many days of history, ending yesterday (default 120)
 * @param {number} [opts.seed]     same seed + same `today` = same data
 * @param {Date|string} [opts.today] the day the history leads up to (default: now)
 * @param {number} [opts.planDays] also plan deposits for this many days
 *   starting today, returned separately as `upcoming` so the hosted demo can
 *   release them as their time comes. Planned days are not realistic on
 *   purpose: deposits are spread around the clock, Sundays included, so a
 *   visitor always walks into a day in progress, whatever their time zone.
 */
export function buildDemoData({ members = 300, days = 120, seed = 7, today = new Date(), planDays = 0 } = {}) {
  const rand = rng(seed)
  const pick = arr => arr[Math.floor(rand() * arr.length)]
  const between = (lo, hi) => lo + rand() * (hi - lo)
  const uuid = () => {
    const h = n => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('')
    return `${h(8)}-${h(4)}-4${h(3)}-a${h(3)}-${h(12)}`
  }

  // History runs up to the end of yesterday, in UTC (Ghana is UTC all year).
  const t = new Date(today)
  const todayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())
  const firstDay = todayStart - days * DAY_MS
  const lastDay = days + planDays // day index `days` is today

  const bankerCount = Math.max(2, Math.min(6, Math.round(members / 50)))
  const bankers = Array.from({ length: bankerCount }, (_, i) => ({
    id: uuid(),
    full_name: `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
    phone: `0990000${String(i + 1).padStart(3, '0')}`,
    employee_id: `DEMO-B${String(i + 1).padStart(2, '0')}`,
  }))
  const anomalyBanker = bankers.find(b => b.employee_id === ANOMALY_EMPLOYEE_ID) ?? null

  const clients = []
  const events = [] // everything that will become a ledger row, sorted later

  for (let i = 0; i < members; i++) {
    // Pick a habit by its share of the membership
    let roll = rand()
    const habit = HABITS.find(h => (roll -= h.share) < 0) ?? HABITS[0]
    const banker = bankers[i % bankers.length]
    const client = {
      id: uuid(),
      full_name: `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
      phone: `099${String(1000000 + i).padStart(7, '0')}`,
      account_number: `DEMO-${String(i + 1).padStart(4, '0')}`,
      address: pick(PLACES),
      assigned_banker_id: banker.id,
      habit: habit.kind,
      // Joined somewhere in the first third of the period (or before it)
      created_at: new Date(firstDay + Math.floor(between(-20, days / 3)) * DAY_MS).toISOString(),
    }
    client.momo_number = rand() < 0.7 ? client.phone : null
    clients.push(client)

    const usual = pick(habit.amounts)                 // members tend to save the same amount
    const usualMinute = Math.floor(between(8 * 60, 16 * 60)) // and at about the same time of day
    const marketDay = 1 + Math.floor(rand() * 6)      // Mon..Sat, for weekly savers
    const lapsedFrom = days - Math.floor(between(30, 55))
    const joined = Math.max(0, Math.round((Date.parse(client.created_at) - firstDay) / DAY_MS))

    for (let d = joined; d < lastDay; d++) {
      const dayStart = firstDay + d * DAY_MS
      const weekday = new Date(dayStart).getUTCDay()
      const planned = d >= days
      if (weekday === 0 && !planned) continue // no collection on Sundays

      let chance = habit.chance
      if (habit.kind === 'weekly' && weekday !== marketDay) continue
      if (habit.kind === 'lapsed' && d >= lapsedFrom) continue
      if (habit.kind === 'drifting') {
        // Saving fades out over the last 45 days
        const left = days - d
        if (left < 45) chance *= Math.max(0.03, left / 45) ** 1.5
      }
      if (rand() > chance) continue

      // Usually the member's habitual time; the anomaly officer enters
      // most of theirs in one burst just before closing.
      let minute = usualMinute + Math.floor(between(-40, 40))
      if (banker === anomalyBanker && rand() < 0.8) minute = Math.floor(between(16 * 60 + 25, 16 * 60 + 58))

      const amount = rand() < 0.85 ? usual : pick(habit.amounts)
      const deposit = {
        id: uuid(),
        at: planned
          ? dayStart + Math.floor(rand() * DAY_MS) // any time of day (see planDays)
          : dayStart + minute * 60_000 + Math.floor(rand() * 60_000),
        client, banker: rand() < 0.95 ? banker : null,
        amount, type: 'deposit', method: rand() < 0.12 ? 'momo' : 'cash', notes: null,
      }
      events.push(deposit)

      // A small share of entries are mistakes, corrected the next morning.
      const mistakeRate = banker === anomalyBanker ? 0.06 : 0.008
      if (deposit.banker && rand() < mistakeRate && d < days - 1) {
        events.push({
          id: uuid(),
          at: dayStart + DAY_MS + Math.floor(between(8.5 * 60, 10 * 60)) * 60_000,
          client, banker: deposit.banker, amount, type: 'reversal', method: deposit.method,
          reverses: deposit,
          notes: `Reverses deposit of ${fmtDay(deposit.at)}: ${pick(['entered twice', 'wrong client', 'wrong amount entered', 'typed an extra zero'])}`,
        })
      }
    }

    // Now and then a member takes most of their savings out.
    for (let d = joined + 25; d < days; d += Math.floor(between(28, 50))) {
      const dayStart = firstDay + d * DAY_MS
      if (new Date(dayStart).getUTCDay() === 0) continue
      if (rand() < 0.55) {
        events.push({
          id: uuid(),
          at: dayStart + Math.floor(between(11 * 60, 15 * 60)) * 60_000,
          client, banker, type: 'withdrawal', method: 'cash', notes: null,
          fraction: between(0.4, 0.9), // of whatever the balance is by then
        })
      }
    }
  }

  // Walk the ledger in time order, exactly as the database will, so no
  // withdrawal or correction is ever emitted that the balance rules
  // would refuse.
  events.sort((a, b) => a.at - b.at)
  const balance = new Map()
  const reversed = new Set()
  const transactions = []
  const upcoming = [] // planned for today onward; not part of the loaded history
  const row = e => ({
    id: e.id,
    client_id: e.client.id,
    banker_id: e.banker?.id ?? null,
    amount: e.amount,
    type: e.type,
    method: e.method,
    notes: e.notes,
    reverses_id: e.reverses?.id ?? null,
    created_at: new Date(e.at).toISOString(),
  })
  for (const e of events) {
    const bal = balance.get(e.client.id) ?? 0
    if (e.at >= todayStart) {
      // Only plain deposits are planned ahead: they can never be
      // refused, whatever a demo visitor has done in the meantime.
      if (e.type === 'deposit') upcoming.push(row(e))
      continue
    }
    if (e.type === 'deposit') {
      balance.set(e.client.id, bal + e.amount)
    } else if (e.type === 'withdrawal') {
      const amount = Math.floor((bal * e.fraction) / 5) * 5 // paid out in round figures
      if (amount < 20) continue
      e.amount = amount
      balance.set(e.client.id, bal - amount)
    } else {
      if (bal < e.amount || reversed.has(e.reverses.id)) continue
      reversed.add(e.reverses.id)
      balance.set(e.client.id, bal - e.amount)
    }
    transactions.push(row(e))
  }

  return { bankers, clients, transactions, upcoming, balances: balance }
}

function fmtDay(ms) {
  return new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

const q = v => (v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`)

/**
 * Turn the demo union into SQL. Safe to run again: it clears the demo
 * organization's own rows first and touches no other organization.
 * Meant for the Supabase SQL editor (or any owner connection), where
 * row-level security does not apply.
 */
export function demoDataSql(data) {
  const org = q(DEMO_ORG_ID)
  const out = []
  out.push(`-- Demo data for "${DEMO_ORG_NAME}". Generated by scripts/demo-data.mjs. Do not edit by hand.`)
  out.push(`-- ${data.clients.length} members, ${data.bankers.length} field officers, ${data.transactions.length} ledger entries.`)
  out.push('begin;')
  out.push(`insert into organizations (id, name, is_demo) values (${org}, ${q(DEMO_ORG_NAME)}, true) on conflict (id) do update set name = excluded.name, is_demo = true;`)

  // Clear the previous demo data. Only this organization's rows.
  out.push(`delete from withdrawal_requests where org_id = ${org};`)
  out.push(`delete from transactions where org_id = ${org};`)
  out.push(`delete from accounts where org_id = ${org};`)
  out.push(`delete from clients where org_id = ${org};`)
  out.push(`delete from audit_log where org_id = ${org};`)

  // Officers are upserted, not deleted, so a demo login linked to one keeps working.
  out.push(
    'insert into bankers (id, full_name, phone, employee_id, org_id) values\n' +
      data.bankers.map(b => `  (${q(b.id)}, ${q(b.full_name)}, ${q(b.phone)}, ${q(b.employee_id)}, ${org})`).join(',\n') +
      '\non conflict (id) do update set full_name = excluded.full_name, phone = excluded.phone, employee_id = excluded.employee_id, is_active = true;'
  )

  for (const rows of chunk(data.clients, 200)) {
    out.push(
      'insert into clients (id, full_name, phone, momo_number, account_number, address, org_id, assigned_banker_id, created_at) values\n' +
        rows.map(c => `  (${q(c.id)}, ${q(c.full_name)}, ${q(c.phone)}, ${q(c.momo_number)}, ${q(c.account_number)}, ${q(c.address)}, ${org}, ${q(c.assigned_banker_id)}, ${q(c.created_at)})`).join(',\n') +
        ';'
    )
  }

  // In time order: the balance trigger runs per row, in this order.
  // Each correction starts a new statement. The database checks a
  // correction against the member's balance BEFORE inserting it, but
  // balances are only updated when a statement finishes, so a
  // correction in the same statement as the deposits before it would
  // be judged against a stale balance.
  for (const rows of statements(data.transactions, 500)) {
    out.push(
      'insert into transactions (id, client_id, banker_id, org_id, amount, type, method, notes, reverses_id, created_at) values\n' +
        rows.map(t => `  (${q(t.id)}, ${q(t.client_id)}, ${q(t.banker_id)}, ${org}, ${t.amount}, ${q(t.type)}, ${q(t.method)}, ${q(t.notes)}, ${q(t.reverses_id)}, ${q(t.created_at)})`).join(',\n') +
        ';'
    )
  }

  // Seeding is not something a person did; keep it out of the demo's audit log.
  out.push(`delete from audit_log where org_id = ${org};`)
  out.push('commit;')
  return out.join('\n') + '\n'
}

// Split ledger rows into INSERT statements of at most `size` rows,
// starting a new one at every correction (see demoDataSql).
function statements(rows, size) {
  const out = []
  let current = []
  for (const row of rows) {
    if (current.length >= size || (row.type === 'reversal' && current.length > 0)) {
      out.push(current)
      current = []
    }
    current.push(row)
  }
  if (current.length > 0) out.push(current)
  return out
}

function chunk(arr, size) {
  const out = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

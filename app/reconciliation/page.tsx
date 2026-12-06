import { createClient } from '@/lib/supabase-server'
import ReconToolbar from '@/components/ReconToolbar'
import { formatGHS, accraDateString } from '@/lib/format'

// Live data — always fetch fresh, never serve a build-time snapshot
export const dynamic = 'force-dynamic'

type BankerTotals = {
  key: string
  name: string
  cashIn: number
  momoIn: number
  cashOut: number
  momoOut: number
  count: number
  reversedCount: number
  reversedAmount: number
}

// Shape returned by the daily_reconciliation() database function
type ReconRow = {
  banker_id: string | null
  banker_name: string
  cash_in: number
  momo_in: number
  cash_out: number
  momo_out: number
  txn_count: number
  reversed_count: number
  reversed_amount: number
}

// End-of-day reconciliation: replaces the manual cash-count ritual.
// "Expected cash on hand" is what each banker should physically
// hand over: cash collected minus cash withdrawals they paid out.
export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>
}) {
  const { date } = await searchParams
  const day = date ?? accraDateString() // the union's "today", not the server's

  const supabase = await createClient()
  // Grouped and summed in the database (migration 011), so the
  // report is complete however busy the day was. Opening balances
  // are left out (not cash a banker handled) and an entry that was
  // later corrected counts for nothing on the day it was made.
  const { data, error } = /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? await supabase.rpc('daily_reconciliation', { p_day: day })
    : { data: null, error: { message: 'Invalid date' } }

  if (error) return <p style={{ color: 'var(--danger)', padding: 20 }}>Error: {error.message}</p>

  const rows: BankerTotals[] = ((data ?? []) as ReconRow[])
    .map(r => ({
      key: r.banker_id ?? 'office',
      name: r.banker_name,
      cashIn: Number(r.cash_in),
      momoIn: Number(r.momo_in),
      cashOut: Number(r.cash_out),
      momoOut: Number(r.momo_out),
      count: Number(r.txn_count),
      reversedCount: Number(r.reversed_count),
      reversedAmount: Number(r.reversed_amount),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))

  const total = rows.reduce(
    (acc, r) => ({
      cashIn: acc.cashIn + r.cashIn,
      momoIn: acc.momoIn + r.momoIn,
      cashOut: acc.cashOut + r.cashOut,
      momoOut: acc.momoOut + r.momoOut,
      count: acc.count + r.count,
      reversedCount: acc.reversedCount + r.reversedCount,
    }),
    { cashIn: 0, momoIn: 0, cashOut: 0, momoOut: 0, count: 0, reversedCount: 0 }
  )

  const displayDate = new Date(`${day}T12:00:00`).toLocaleDateString('en-GH', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  })

  const cell = { padding: '10px 12px', fontSize: 13, fontVariantNumeric: 'tabular-nums' as const }

  return (
    <div>
      {/* Hide app chrome when printing — the report is the artifact */}
      <style>{`@media print { header, nav, .no-print { display: none !important } body { background: #fff } }`}</style>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8, gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ color: 'var(--text)', fontWeight: 700, fontSize: 24 }}>Daily reconciliation</h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>{displayDate}</p>
        </div>
        <ReconToolbar date={day} />
      </div>

      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginBottom: 20 }}>
        {total.count} transaction{total.count === 1 ? '' : 's'} recorded.
        {total.reversedCount > 0 &&
          ` ${total.reversedCount} more ${total.reversedCount === 1 ? 'was' : 'were'} corrected and ${total.reversedCount === 1 ? 'is' : 'are'} not counted.`}
      </p>

      {rows.length === 0 ? (
        <div style={{
          background: 'var(--bg)', border: '1px solid var(--border)',
          borderRadius: 'var(--radius-card)', padding: '48px 20px',
          textAlign: 'center', color: 'var(--text-muted)', fontSize: 14,
        }}>
          No transactions on this day.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {rows.map(r => {
            const expectedCash = r.cashIn - r.cashOut
            return (
              <div key={r.key} style={{
                background: 'var(--bg)', border: '1px solid var(--border)',
                borderRadius: 'var(--radius-card)', boxShadow: 'var(--shadow-card)', overflow: 'hidden',
              }}>
                <div style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  padding: '12px 16px', borderBottom: '1px solid var(--border)',
                }}>
                  <p style={{ color: 'var(--text)', fontWeight: 700, fontSize: 15 }}>{r.name}</p>
                  <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>{r.count} txns</p>
                </div>

                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <tbody>
                    <tr>
                      <td style={{ ...cell, color: 'var(--text-secondary)' }}>Cash collected</td>
                      <td style={{ ...cell, textAlign: 'right', color: 'var(--success)', fontWeight: 600 }}>{formatGHS(r.cashIn)}</td>
                    </tr>
                    <tr>
                      <td style={{ ...cell, color: 'var(--text-secondary)' }}>MoMo collected</td>
                      <td style={{ ...cell, textAlign: 'right', color: 'var(--success)', fontWeight: 600 }}>{formatGHS(r.momoIn)}</td>
                    </tr>
                    <tr>
                      <td style={{ ...cell, color: 'var(--text-secondary)' }}>Cash paid out</td>
                      <td style={{ ...cell, textAlign: 'right', color: 'var(--danger)', fontWeight: 600 }}>−{formatGHS(r.cashOut)}</td>
                    </tr>
                    {r.momoOut > 0 && (
                      <tr>
                        <td style={{ ...cell, color: 'var(--text-secondary)' }}>MoMo paid out</td>
                        <td style={{ ...cell, textAlign: 'right', color: 'var(--danger)', fontWeight: 600 }}>−{formatGHS(r.momoOut)}</td>
                      </tr>
                    )}
                    <tr style={{ borderTop: '2px solid var(--border)' }}>
                      <td style={{ ...cell, color: 'var(--text)', fontWeight: 700 }}>Expected cash on hand</td>
                      <td style={{ ...cell, textAlign: 'right', color: 'var(--text)', fontWeight: 700, fontSize: 15 }}>
                        {formatGHS(expectedCash)}
                      </td>
                    </tr>
                  </tbody>
                </table>
                {r.reversedCount > 0 && (
                  <p style={{ padding: '10px 16px', borderTop: '1px solid var(--border)', color: 'var(--text-muted)', fontSize: 12 }}>
                    {r.reversedCount} entr{r.reversedCount === 1 ? 'y' : 'ies'} totalling {formatGHS(r.reversedAmount)} corrected by the office. Not counted above.
                  </p>
                )}
              </div>
            )
          })}

          {/* Union totals */}
          <div style={{
            background: 'var(--accent)', borderRadius: 'var(--radius-card)', padding: '16px 20px',
          }}>
            <p style={{ color: 'rgba(249,250,251,0.75)', fontSize: 13, fontWeight: 500 }}>
              Union total — expected cash on hand
            </p>
            <p style={{ color: '#f9fafb', fontWeight: 700, fontSize: 26, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
              {formatGHS(total.cashIn - total.cashOut)}
            </p>
            <p style={{ color: 'rgba(249,250,251,0.75)', fontSize: 12, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
              Deposits {formatGHS(total.cashIn + total.momoIn)} · Withdrawals {formatGHS(total.cashOut + total.momoOut)} · MoMo (no cash) {formatGHS(total.momoIn)}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}

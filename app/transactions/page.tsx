import { createClient } from '@/lib/supabase-server'
import type { Transaction } from '@/lib/supabase'
import LogDepositButton from '@/components/LogDepositButton'
import TransactionFilters from '@/components/TransactionFilters'
import Pager from '@/components/Pager'
import { formatGHS } from '@/lib/format'
import { txnDisplay } from '@/lib/txn-display'

// Live data — always fetch fresh, never serve a build-time snapshot
export const dynamic = 'force-dynamic'

const formatDateTime = (d: string) => {
  const dt = new Date(d)
  return dt.toLocaleDateString('en-GH', { day: 'numeric', month: 'short' }) +
    ' · ' + dt.toLocaleTimeString('en-GH', { hour: '2-digit', minute: '2-digit' })
}

const PAGE_SIZE = 50

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; method?: string; banker?: string; from?: string; to?: string; page?: string }>
}) {
  const { type, method, banker, from, to, page: pageParam } = await searchParams
  const page = Math.max(1, parseInt(pageParam ?? '1', 10) || 1)
  const offset = (page - 1) * PAGE_SIZE
  const supabase = await createClient()

  let query = supabase
    .from('transactions')
    .select('*, clients(full_name, account_number), bankers(full_name)', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(offset, offset + PAGE_SIZE) // one extra row → hasMore

  if (type === 'deposit' || type === 'withdrawal' || type === 'reversal') query = query.eq('type', type)
  if (method === 'cash' || method === 'momo')      query = query.eq('method', method)
  if (banker)                                       query = query.eq('banker_id', banker)
  if (from) query = query.gte('created_at', `${from}T00:00:00`)
  if (to)   query = query.lte('created_at', `${to}T23:59:59.999`)

  const [{ data: rows, error, count }, { data: bankers }] = await Promise.all([
    query,
    supabase.from('bankers').select('id, full_name').order('full_name'),
  ])

  if (error) return <p style={{ color: 'var(--danger)', padding: 20 }}>Error: {error.message}</p>

  const hasMore = (rows ?? []).length > PAGE_SIZE
  const transactions = (rows ?? []).slice(0, PAGE_SIZE)

  // Which entries on this page have since been corrected? The
  // reversal may sit on another page (or be filtered out), so ask
  // for it directly. A corrected deposit must not count toward the
  // page total, matching the dashboard and the daily report.
  const pageIds = transactions.map(t => t.id)
  const { data: reversals, error: reversalError } = pageIds.length
    ? await supabase.from('transactions').select('reverses_id').in('reverses_id', pageIds)
    : { data: [], error: null }

  if (reversalError) return <p style={{ color: 'var(--danger)', padding: 20 }}>Error: {reversalError.message}</p>

  const correctedIds = new Set((reversals ?? []).map(r => r.reverses_id as string))

  const totalDeposits = transactions
    .filter(t => t.type === 'deposit' && !correctedIds.has(t.id))
    .reduce((s, t) => s + Number(t.amount), 0)

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 }}>
        <div>
          <h1 style={{ color: 'var(--text)', fontWeight: 700, fontSize: 24 }}>Transactions</h1>
          <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>
            {count ?? transactions.length} records · {formatGHS(totalDeposits)} deposited on this page
          </p>
        </div>
        {/* Desktop — mobile uses bottom nav */}
        <div className="hidden md:block">
          <LogDepositButton />
        </div>
      </div>

      <TransactionFilters bankers={bankers ?? []} />

      <div
        style={{
          background: 'var(--bg)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--radius-card)',
          boxShadow: 'var(--shadow-card)',
          overflow: 'hidden',
        }}
      >
        {(transactions ?? []).length === 0 ? (
          <div style={{ padding: '48px 20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 14 }}>
            No transactions yet.
          </div>
        ) : (
          (transactions ?? []).map((txn: Transaction, i: number) => (
            <div
              key={txn.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                // minHeight, not height: a long note (an offline sync or a
                // correction reason) wraps onto extra lines, and a fixed
                // row made it spill over the row below.
                padding: '10px 20px',
                minHeight: 64,
                borderTop: i === 0 ? 'none' : '1px solid var(--border)',
                gap: 12,
              }}
            >
              {/* Type badge */}
              <div
                style={{
                  width: 36, height: 36, borderRadius: '50%', flexShrink: 0,
                  background: txn.type === 'withdrawal' ? '#fff1f2' : txn.type === 'deposit' ? '#d1fae5' : 'var(--surface-2)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: txnDisplay(txn.type).color,
                  fontWeight: 700, fontSize: 16,
                }}
                aria-hidden
              >
                {txn.type === 'reversal' ? '↺' : txn.type === 'withdrawal' ? '↓' : '↑'}
              </div>

              {/* Client + meta */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ color: 'var(--text)', fontWeight: 500, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {txn.clients?.full_name ?? '—'}
                </p>
                <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  {txn.type === 'reversal' ? 'Correction · ' : ''}
                  {correctedIds.has(txn.id) ? 'Corrected · ' : ''}
                  {txn.type === 'opening' ? 'Opening balance' : txn.method === 'momo' ? 'MoMo' : 'Cash'}
                  {txn.bankers?.full_name ? ` · ${txn.bankers.full_name}` : ''}
                  {txn.notes ? ` · ${txn.notes}` : ''}
                </p>
              </div>

              {/* Amount + time */}
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <p
                  style={{
                    fontWeight: 600, fontSize: 14, fontVariantNumeric: 'tabular-nums',
                    // A corrected entry stays on record but no longer counts:
                    // struck through and dimmed, as on the client page.
                    color: correctedIds.has(txn.id) ? 'var(--text-dim)' : txnDisplay(txn.type).color,
                    textDecoration: correctedIds.has(txn.id) ? 'line-through' : 'none',
                  }}
                >
                  {txnDisplay(txn.type).sign}{formatGHS(Number(txn.amount))}
                </p>
                <p style={{ color: 'var(--text-dim)', fontSize: 11, marginTop: 2 }}>
                  {formatDateTime(txn.created_at)}
                </p>
              </div>
            </div>
          ))
        )}
      </div>

      <Pager
        basePath="/transactions"
        page={page}
        hasMore={hasMore}
        params={{ type, method, banker, from, to }}
      />
    </div>
  )
}

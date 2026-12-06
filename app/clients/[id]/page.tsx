import { createClient } from '@/lib/supabase-server'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import { ArrowDownCircle, ArrowUpCircle, Clock, Wifi, Phone, MapPin, Undo2 } from 'lucide-react'
import { formatGHS } from '@/lib/format'
import { accountBalance, type TransactionType } from '@/lib/supabase'
import { fetchAll } from '@/lib/fetch-all'
import { txnDisplay } from '@/lib/txn-display'
import ReverseEntryButton from '@/components/ReverseEntryButton'
import AssignBankerSelect from '@/components/AssignBankerSelect'

// Live data — always fetch fresh, never serve a build-time snapshot
export const dynamic = 'force-dynamic'

type Txn = {
  id: string
  amount: number
  type: TransactionType
  method: 'cash' | 'momo'
  notes: string | null
  reverses_id: string | null
  created_at: string
  bankers: { full_name: string } | null
}

const formatDateTime = (d: string) => {
  const dt = new Date(d)
  return dt.toLocaleDateString('en-GH', { day: 'numeric', month: 'short', year: 'numeric' }) +
    ' · ' + dt.toLocaleTimeString('en-GH', { hour: '2-digit', minute: '2-digit' })
}

export default async function ClientDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()

  const [{ data: client }, { data: txns, error: txnError }, { data: pending }, { data: bankers }] = await Promise.all([
    supabase.from('clients').select('*, accounts(balance)').eq('id', id).single(),
    // The full history, page by page: the running balance below is
    // only right if no entry is missing.
    fetchAll<Txn>((from, to) =>
      supabase
        .from('transactions')
        .select('id, amount, type, method, notes, reverses_id, created_at, bankers(full_name)')
        .eq('client_id', id)
        .order('created_at', { ascending: true })
        .order('id')
        .range(from, to)
        .overrideTypes<Txn[], { merge: false }>()
    ),
    supabase
      .from('withdrawal_requests')
      .select('id, amount, method, created_at')
      .eq('client_id', id)
      .eq('status', 'pending')
      .order('created_at', { ascending: true }),
    supabase.from('bankers').select('id, full_name, is_active').order('full_name'),
  ])

  if (!client) notFound()
  if (txnError) return <p style={{ color: 'var(--danger)', padding: 20 }}>Error loading history: {txnError.message}</p>

  const balance = accountBalance(client.accounts)

  // A reversal undoes one earlier entry, so it moves the balance the
  // opposite way to that entry. Both always belong to this client.
  const typeById = new Map(txns.map(t => [t.id, t.type]))
  const correctedIds = new Set(txns.flatMap(t => (t.reverses_id ? [t.reverses_id] : [])))
  const deltaOf = (t: Txn) => {
    const amt = Number(t.amount)
    if (t.type === 'withdrawal') return -amt
    if (t.type === 'reversal') return typeById.get(t.reverses_id ?? '') === 'withdrawal' ? amt : -amt
    return amt
  }

  // Running balance: walk the ledger oldest-first, then show newest-first
  const timeline = txns
    .reduce<Array<Txn & { delta: number; balanceAfter: number }>>((acc, t) => {
      const prev = acc.length > 0 ? acc[acc.length - 1].balanceAfter : 0
      const delta = deltaOf(t)
      acc.push({ ...t, delta, balanceAfter: prev + delta })
      return acc
    }, [])
    .reverse()

  return (
    <div>
      {/* Back */}
      <Link href="/clients" style={{ color: 'var(--accent)', fontSize: 14, fontWeight: 500, textDecoration: 'none' }}>
        ← Clients
      </Link>

      {/* Profile header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginTop: 16, marginBottom: 20 }}>
        <div style={{
          width: 52, height: 52, borderRadius: '50%', background: 'var(--surface-2)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--accent)', fontWeight: 700, fontSize: 20, flexShrink: 0,
        }}>
          {client.full_name.charAt(0)}
        </div>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ color: 'var(--text)', fontWeight: 700, fontSize: 22 }}>{client.full_name}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 2, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-dim)', fontSize: 12, fontFamily: 'monospace' }}>
              {client.account_number ?? '—'}
            </span>
            {client.momo_number && (
              <span style={{ display: 'flex', alignItems: 'center', gap: 3, color: 'var(--warning)', fontSize: 12 }}>
                <Wifi size={11} /> MoMo
              </span>
            )}
            <span
              style={{
                display: 'inline-block',
                background: client.is_active ? '#d1fae5' : 'var(--surface)',
                color: client.is_active ? '#065f46' : 'var(--text-muted)',
                fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 99,
              }}
            >
              {client.is_active ? 'Active' : 'Inactive'}
            </span>
          </div>
        </div>
      </div>

      {/* Balance card */}
      <div style={{
        background: 'var(--accent)', borderRadius: 'var(--radius-card)',
        padding: '20px 24px', marginBottom: 16,
      }}>
        <p style={{ color: 'rgba(249,250,251,0.75)', fontSize: 13, fontWeight: 500 }}>Current balance</p>
        <p style={{ color: '#f9fafb', fontWeight: 700, fontSize: 30, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
          {formatGHS(Number(balance))}
        </p>
      </div>

      {/* Contact details */}
      <div style={{
        background: 'var(--bg)', border: '1px solid var(--border)',
        borderRadius: 'var(--radius-card)', padding: '14px 20px', marginBottom: 24,
        display: 'flex', flexDirection: 'column', gap: 8,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)', fontSize: 13 }}>
          <Phone size={14} style={{ color: 'var(--text-dim)' }} />
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{client.phone}</span>
          {client.momo_number && client.momo_number !== client.phone && (
            <span style={{ color: 'var(--text-dim)', fontVariantNumeric: 'tabular-nums' }}>
              · MoMo {client.momo_number}
            </span>
          )}
        </div>
        {client.address && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)', fontSize: 13 }}>
            <MapPin size={14} style={{ color: 'var(--text-dim)' }} />
            {client.address}
          </div>
        )}
      </div>

      {/* Which banker's daily route this client is on */}
      <div style={{ marginBottom: 24 }}>
        <AssignBankerSelect
          clientId={client.id}
          assignedBankerId={client.assigned_banker_id ?? null}
          bankers={bankers ?? []}
        />
      </div>

      {/* Pending withdrawals for this client */}
      {(pending ?? []).length > 0 && (
        <div style={{ marginBottom: 24 }}>
          <h2 style={{ color: 'var(--text)', fontWeight: 600, fontSize: 15, marginBottom: 8 }}>Pending withdrawals</h2>
          <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 'var(--radius-card)', overflow: 'hidden' }}>
            {(pending ?? []).map((p, i) => (
              <div key={p.id} style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px',
                borderTop: i === 0 ? 'none' : '1px solid #fed7aa',
              }}>
                <Clock size={16} style={{ color: 'var(--warning)' }} />
                <span style={{ color: 'var(--text)', fontSize: 14, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                  {formatGHS(Number(p.amount))}
                </span>
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                  awaiting approval · {formatDateTime(p.created_at)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Timeline */}
      <h2 style={{ color: 'var(--text)', fontWeight: 600, fontSize: 17, marginBottom: 12 }}>
        History
        <span style={{ color: 'var(--text-muted)', fontWeight: 400, fontSize: 13, marginLeft: 8 }}>
          {timeline.length} transaction{timeline.length === 1 ? '' : 's'}
        </span>
      </h2>

      <div style={{
        background: 'var(--bg)', border: '1px solid var(--border)',
        borderRadius: 'var(--radius-card)', boxShadow: 'var(--shadow-card)', overflow: 'hidden',
      }}>
        {timeline.map((t, i) => {
          const d = txnDisplay(t.type)
          const corrected = correctedIds.has(t.id)
          const summary = `${d.label.toLowerCase()} of ${formatGHS(Number(t.amount))} on ${formatDateTime(t.created_at)}`
          return (
            <div key={t.id} style={{
              padding: '12px 20px', minHeight: 64,
              borderTop: i === 0 ? 'none' : '1px solid var(--border)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {t.type === 'reversal'
                  ? <Undo2 size={20} style={{ color: d.color, flexShrink: 0 }} aria-hidden />
                  : t.type === 'withdrawal'
                    ? <ArrowUpCircle size={20} style={{ color: corrected ? 'var(--text-dim)' : d.color, flexShrink: 0 }} aria-hidden />
                    : <ArrowDownCircle size={20} style={{ color: corrected ? 'var(--text-dim)' : d.color, flexShrink: 0 }} aria-hidden />}

                <div style={{ flex: 1, minWidth: 0 }}>
                  <p style={{ color: 'var(--text)', fontSize: 14, fontWeight: 500 }}>
                    {d.label}
                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>
                      {t.type !== 'opening' && ` · ${t.method === 'momo' ? 'MoMo' : 'Cash'}`}
                      {t.bankers?.full_name ? ` · ${t.bankers.full_name}` : ''}
                    </span>
                    {corrected && (
                      <span style={{
                        marginLeft: 8, background: 'var(--surface)', color: 'var(--text-muted)',
                        fontSize: 10, fontWeight: 600, padding: '1px 6px', borderRadius: 99,
                      }}>
                        Corrected
                      </span>
                    )}
                  </p>
                  <p style={{ color: 'var(--text-dim)', fontSize: 12, marginTop: 1 }}>
                    {formatDateTime(t.created_at)}
                    {t.notes ? ` — ${t.notes}` : ''}
                  </p>
                </div>

                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <p style={{
                    color: corrected ? 'var(--text-dim)' : d.color,
                    textDecoration: corrected ? 'line-through' : 'none',
                    fontWeight: 600, fontSize: 14, fontVariantNumeric: 'tabular-nums',
                  }}>
                    {t.delta < 0 ? '−' : '+'}{formatGHS(Number(t.amount))}
                  </p>
                  <p style={{ color: 'var(--text-dim)', fontSize: 11, fontVariantNumeric: 'tabular-nums', marginTop: 1 }}>
                    bal {formatGHS(t.balanceAfter)}
                  </p>
                </div>
              </div>

              {t.type !== 'reversal' && !corrected && (
                <ReverseEntryButton transactionId={t.id} summary={summary} />
              )}
            </div>
          )
        })}

        {timeline.length === 0 && (
          <div style={{ padding: '48px 20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 14 }}>
            No transactions yet.
          </div>
        )}
      </div>
    </div>
  )
}

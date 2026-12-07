'use client'

import { useId, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase-browser'

const supabase = createClient()

// Admin-only: correct a wrong ledger entry. Nothing is edited or
// deleted. The database adds a reversal entry that undoes this one
// (and refuses if it was already corrected, or if undoing a deposit
// would take the balance below zero). A reason is required and is
// kept on the ledger and in the audit log.
export default function ReverseEntryButton({ transactionId, summary }: { transactionId: string; summary: string }) {
  const router = useRouter()
  const reasonId = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!reason.trim()) return
    setBusy(true)
    setError(null)
    const { error } = await supabase.rpc('reverse_transaction', {
      p_transaction_id: transactionId,
      p_reason: reason.trim(),
    })
    setBusy(false)
    if (error) { setError(error.message); return }
    setOpen(false)
    setReason('')
    router.refresh()
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Correct this entry: ${summary}`}
        style={{
          background: 'none', border: 'none', color: 'var(--accent)',
          fontSize: 12, fontWeight: 600, cursor: 'pointer',
          padding: '8px 0', fontFamily: 'inherit',
        }}
      >
        Correct
      </button>
    )
  }

  return (
    <form onSubmit={submit} style={{ marginTop: 8, background: 'var(--surface)', borderRadius: 'var(--radius-card)', padding: 12 }}>
      <label htmlFor={reasonId} style={{ display: 'block', color: 'var(--text-secondary)', fontSize: 13, fontWeight: 500, marginBottom: 6 }}>
        Why is this entry wrong?
      </label>
      <input
        id={reasonId}
        type="text"
        required
        autoFocus
        maxLength={200}
        placeholder="e.g. typed 500 instead of 50"
        value={reason}
        onChange={e => setReason(e.target.value)}
        style={{
          width: '100%', background: 'var(--bg)', border: '1px solid var(--border)',
          borderRadius: 8, padding: '10px 12px', fontSize: 14, color: 'var(--text)',
          fontFamily: 'inherit',
        }}
      />
      <p style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 6 }}>
        This reverses {summary}. Both entries stay on record. If the amount was wrong, record the right one afterwards.
      </p>
      {error && (
        <p role="alert" style={{ color: 'var(--danger)', fontSize: 13, marginTop: 8 }}>{error}</p>
      )}
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button
          type="submit"
          disabled={busy || !reason.trim()}
          style={{
            background: busy || !reason.trim() ? 'var(--border)' : 'var(--danger)', color: '#f9fafb',
            border: 'none', borderRadius: 'var(--radius-btn)', padding: '10px 14px',
            fontSize: 13, fontWeight: 600, fontFamily: 'inherit',
            cursor: busy || !reason.trim() ? 'not-allowed' : 'pointer',
          }}
        >
          {busy ? 'Reversing…' : 'Reverse entry'}
        </button>
        <button
          type="button"
          onClick={() => { setOpen(false); setError(null) }}
          style={{
            background: 'var(--bg)', color: 'var(--text-secondary)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-btn)', padding: '10px 14px',
            fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

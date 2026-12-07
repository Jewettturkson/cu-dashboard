'use client'

import { useId, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase-browser'

const supabase = createClient()

type BankerOption = { id: string; full_name: string; is_active: boolean }

// Admin-only: put a client on a banker's daily route. The banker
// can still collect from anyone; assignment decides whose "My
// route" list the client appears on. Saves on change.
export default function AssignBankerSelect({
  clientId,
  assignedBankerId,
  bankers,
}: {
  clientId: string
  assignedBankerId: string | null
  bankers: BankerOption[]
}) {
  const router = useRouter()
  const selectId = useId()
  const [value, setValue] = useState(assignedBankerId ?? '')
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState<string | null>(null)

  const change = async (next: string) => {
    const previous = value
    setValue(next)
    setStatus('saving')
    setError(null)
    const { error } = await supabase
      .from('clients')
      .update({ assigned_banker_id: next || null })
      .eq('id', clientId)
    if (error) {
      setValue(previous) // show what is actually saved
      setStatus('idle')
      setError(error.message)
      return
    }
    setStatus('saved')
    router.refresh()
  }

  // Keep a deactivated banker selectable only while they are the saved choice.
  const options = bankers.filter(b => b.is_active || b.id === value)

  return (
    <div>
      <label htmlFor={selectId} style={{ display: 'block', color: 'var(--text-secondary)', fontSize: 13, fontWeight: 500, marginBottom: 6 }}>
        Collected by (daily route)
      </label>
      <select
        id={selectId}
        value={value}
        disabled={status === 'saving'}
        onChange={e => change(e.target.value)}
        style={{
          width: '100%', background: 'var(--surface)', border: 'none',
          borderRadius: 'var(--radius-card)', padding: '12px 14px',
          fontSize: 15, color: 'var(--text)', fontFamily: 'inherit', appearance: 'auto',
        }}
      >
        <option value="">Not assigned</option>
        {options.map(b => (
          <option key={b.id} value={b.id}>
            {b.full_name}{b.is_active ? '' : ' (inactive)'}
          </option>
        ))}
      </select>
      <p aria-live="polite" style={{ fontSize: 12, marginTop: 6, minHeight: 16, color: error ? 'var(--danger)' : 'var(--text-muted)' }}>
        {error ?? (status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : '')}
      </p>
    </div>
  )
}

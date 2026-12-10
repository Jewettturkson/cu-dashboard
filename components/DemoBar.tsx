'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase-browser'
import { enterDemo, type DemoRole } from '@/lib/demo-client'

const linkStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  padding: '10px 4px', // tall enough to tap
  color: 'inherit',
  fontSize: 13,
  fontWeight: 600,
  textDecoration: 'underline',
  cursor: 'pointer',
}

// Shown on every screen while signed in to the demo organization.
export default function DemoBar({ role }: { role: DemoRole }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const other: DemoRole = role === 'admin' ? 'banker' : 'admin'

  const switchView = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = await enterDemo(other)
      router.push(next)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not switch view.')
    } finally {
      setBusy(false)
    }
  }

  const leave = async () => {
    setBusy(true)
    await createClient().auth.signOut()
    router.push('/login')
    router.refresh()
  }

  return (
    <div
      role="status"
      style={{
        background: '#fff7ed',
        borderBottom: '1px solid #fed7aa',
        color: '#7c2d12', // dark enough on the pale background to read in sunlight
        fontSize: 13,
      }}
    >
      <div
        style={{
          maxWidth: 480,
          margin: '0 auto',
          padding: '0 20px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          columnGap: 12,
        }}
      >
        <span style={{ flex: '1 1 160px', padding: '8px 0' }}>
          <strong>Demo.</strong> {error ?? 'Made-up data, resets every night.'}
        </span>
        <button type="button" onClick={switchView} disabled={busy} style={linkStyle}>
          {other === 'banker' ? 'Field officer view' : 'Manager view'}
        </button>
        <button type="button" onClick={leave} disabled={busy} style={linkStyle}>
          Exit
        </button>
      </div>
    </div>
  )
}

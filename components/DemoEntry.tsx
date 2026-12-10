'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { enterDemo, type DemoRole } from '@/lib/demo-client'
import { CAPTCHA_FAILED_MESSAGE, CAPTCHA_WAIT_MESSAGE, type CaptchaState } from '@/components/Captcha'

// "Try the demo" on the sign-in page. No account needed.
export default function DemoEntry({ captcha }: { captcha: CaptchaState }) {
  const router = useRouter()
  const [busy, setBusy] = useState<DemoRole | null>(null)
  const [error, setError] = useState<string | null>(null)

  const go = async (role: DemoRole) => {
    if (captcha.enabled && !captcha.token) {
      setError(captcha.failed ? CAPTCHA_FAILED_MESSAGE : CAPTCHA_WAIT_MESSAGE)
      return
    }
    setBusy(role)
    setError(null)
    try {
      const next = await enterDemo(role, captcha.token ?? undefined)
      router.push(next)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The demo is not available right now.')
      setBusy(null)
      captcha.reset() // the token was spent on that attempt
    }
  }

  const button = (role: DemoRole, title: string, hint: string) => (
    <button
      type="button"
      onClick={() => go(role)}
      disabled={busy !== null}
      className="pressable"
      style={{
        flex: '1 1 180px',
        minHeight: 64,
        textAlign: 'left',
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 'var(--radius-card)',
        padding: '12px 14px',
        cursor: busy ? 'not-allowed' : 'pointer',
        opacity: busy && busy !== role ? 0.5 : 1,
      }}
    >
      <span style={{ display: 'block', color: 'var(--text)', fontWeight: 600, fontSize: 15 }}>
        {busy === role ? 'Opening…' : title}
      </span>
      <span style={{ display: 'block', color: 'var(--text-muted)', fontSize: 13, marginTop: 2 }}>{hint}</span>
    </button>
  )

  return (
    <section
      aria-labelledby="demo-heading"
      style={{
        width: '100%',
        maxWidth: 440,
        background: 'var(--bg)',
        border: '1px solid var(--border)',
        borderRadius: 16,
        padding: 24,
        marginBottom: 16,
      }}
    >
      <h2 id="demo-heading" style={{ color: 'var(--text)', fontWeight: 600, fontSize: 17 }}>
        Try it without an account
      </h2>
      <p style={{ color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.5, margin: '6px 0 16px' }}>
        A made-up credit union with 250 members and three months of daily savings. Nothing here is real, it resets every
        night, and deposits keep arriving around the clock so there is always a day in progress.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        {button('admin', 'Open as the manager', 'Totals, daily report, corrections')}
        {button('banker', 'Open as a field officer', 'Collect deposits on a route')}
      </div>
      {error && (
        <div
          role="alert"
          style={{
            background: '#fff1f2',
            border: '1px solid #fecdd3',
            borderRadius: 8,
            padding: '10px 14px',
            color: 'var(--danger)',
            fontSize: 13,
            marginTop: 12,
          }}
        >
          {error}
        </div>
      )}
    </section>
  )
}

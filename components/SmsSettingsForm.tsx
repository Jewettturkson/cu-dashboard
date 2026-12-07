'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase-browser'

const supabase = createClient()

const SENDER_MAX = 11 // phone networks show at most 11 characters

// The API key is write-only: it can be saved or replaced here, but
// the database never sends it back, so this form never shows it.
export default function SmsSettingsForm({
  enabled: initialEnabled,
  senderId: initialSender,
  hasKey,
}: {
  enabled: boolean
  senderId: string
  hasKey: boolean
}) {
  const router = useRouter()
  const [enabled, setEnabled] = useState(initialEnabled)
  const [senderId, setSenderId] = useState(initialSender)
  const [apiKey, setApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const senderOk = /^[A-Za-z0-9 ]{1,11}$/.test(senderId.trim())
  const keyMissing = enabled && !hasKey && !apiKey.trim()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setSaved(false)
    setError(null)
    const { error } = await supabase.rpc('save_sms_settings', {
      p_enabled: enabled,
      p_sender_id: senderId.trim(),
      p_api_key: apiKey.trim() || null,
    })
    setSaving(false)
    if (error) { setError(error.message); return }
    setApiKey('')
    setSaved(true)
    router.refresh()
  }

  const inputStyle = {
    width: '100%', background: 'var(--surface)', border: 'none',
    borderRadius: 'var(--radius-card)', padding: '14px 16px',
    fontSize: 15, color: 'var(--text)', fontFamily: 'inherit',
  }
  const labelStyle = {
    display: 'block' as const, color: 'var(--text-secondary)',
    fontSize: 13, fontWeight: 500, marginBottom: 6,
  }
  const hintStyle = { color: 'var(--text-muted)', fontSize: 12, marginTop: 6, lineHeight: 1.5 }

  return (
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <label
        htmlFor="sms-enabled"
        style={{
          display: 'flex', alignItems: 'center', gap: 12, minHeight: 48,
          background: 'var(--bg)', border: '1px solid var(--border)',
          borderRadius: 'var(--radius-card)', padding: '12px 16px', cursor: 'pointer',
        }}
      >
        <input
          id="sms-enabled"
          type="checkbox"
          checked={enabled}
          onChange={e => { setEnabled(e.target.checked); setSaved(false) }}
          style={{ width: 20, height: 20, accentColor: 'var(--accent)' }}
        />
        <span style={{ color: 'var(--text)', fontSize: 15, fontWeight: 600 }}>Send SMS receipts to clients</span>
      </label>

      <div>
        <label style={labelStyle} htmlFor="sms-sender">Sender name</label>
        <input
          id="sms-sender"
          type="text"
          required
          maxLength={SENDER_MAX}
          value={senderId}
          onChange={e => { setSenderId(e.target.value); setSaved(false) }}
          aria-describedby="sms-sender-hint"
          aria-invalid={!senderOk}
          style={inputStyle}
        />
        <p id="sms-sender-hint" style={hintStyle}>
          The name clients see as the sender. Up to {SENDER_MAX} letters, digits or spaces.
          It must match a sender ID approved in your Arkesel account, or messages will not deliver.
        </p>
      </div>

      <div>
        <label style={labelStyle} htmlFor="sms-key">
          Arkesel API key{hasKey ? ' (a key is saved)' : ''}
        </label>
        <input
          id="sms-key"
          type="password"
          autoComplete="off"
          placeholder={hasKey ? 'Leave empty to keep the saved key' : 'Paste the key from your Arkesel dashboard'}
          value={apiKey}
          onChange={e => { setApiKey(e.target.value); setSaved(false) }}
          aria-describedby="sms-key-hint"
          style={inputStyle}
        />
        <p id="sms-key-hint" style={hintStyle}>
          Stored where no screen or login can read it back. To change it, paste a new one.
        </p>
      </div>

      {keyMissing && (
        <p style={{ color: 'var(--warning)', fontSize: 13 }}>
          Add an API key to turn receipts on.
        </p>
      )}
      {error && (
        <div role="alert" style={{ background: '#fff1f2', border: '1px solid #fecdd3', borderRadius: 8, padding: '10px 14px', color: 'var(--danger)', fontSize: 13 }}>
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={saving || !senderOk || keyMissing}
        className="pressable"
        style={{
          background: saving || !senderOk || keyMissing ? 'var(--border)' : 'var(--accent)',
          color: '#f9fafb', border: 'none', borderRadius: 'var(--radius-btn)',
          padding: '14px 20px', fontSize: 15, fontWeight: 600, fontFamily: 'inherit',
          cursor: saving || !senderOk || keyMissing ? 'not-allowed' : 'pointer',
        }}
      >
        {saving ? 'Saving…' : 'Save settings'}
      </button>

      <p aria-live="polite" style={{ color: 'var(--success)', fontSize: 13, minHeight: 18 }}>
        {saved
          ? enabled
            ? 'Saved. Record a small test deposit for a client whose phone you can check, and confirm the text arrives.'
            : 'Saved. Receipts are off.'
          : ''}
      </p>
    </form>
  )
}

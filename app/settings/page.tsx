import Link from 'next/link'
import { createClient } from '@/lib/supabase-server'
import SmsSettingsForm from '@/components/SmsSettingsForm'

// Live data — always fetch fresh, never serve a build-time snapshot
export const dynamic = 'force-dynamic'

// Admin settings. Bankers never reach this page (proxy.ts confines
// them to /collect) and the database functions behind it refuse
// anyone who is not an admin of this union.
export default async function SettingsPage() {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_sms_settings').single()

  const settings = data as { enabled: boolean; sender_id: string; has_key: boolean } | null

  return (
    <div>
      <Link href="/" style={{ color: 'var(--accent)', fontSize: 14, fontWeight: 500, textDecoration: 'none' }}>
        ← Dashboard
      </Link>
      <h1 style={{ color: 'var(--text)', fontWeight: 700, fontSize: 24, marginTop: 12 }}>Settings</h1>

      <h2 style={{ color: 'var(--text)', fontWeight: 600, fontSize: 17, marginTop: 24 }}>SMS receipts</h2>
      <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 4, marginBottom: 16, lineHeight: 1.5 }}>
        When this is on, every deposit, withdrawal and correction sends the client a text with the amount and
        their new balance. It is the client&apos;s own proof of what was recorded, and it replaces the susu book.
        Messages are sent through your Arkesel account and charged to it.
      </p>

      {error || !settings ? (
        <p role="alert" style={{ color: 'var(--danger)', fontSize: 14 }}>
          Could not load SMS settings{error ? `: ${error.message}` : ''}. If this is a new setup, run migration 011 in Supabase.
        </p>
      ) : (
        <SmsSettingsForm enabled={settings.enabled} senderId={settings.sender_id} hasKey={settings.has_key} />
      )}
    </div>
  )
}

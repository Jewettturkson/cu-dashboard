import { createClient } from '@/lib/supabase-server'
import CollectForm, { type ClientRow } from '@/components/CollectForm'
import { fetchAll } from '@/lib/fetch-all'

// Live data — always fetch fresh, never serve a build-time snapshot
export const dynamic = 'force-dynamic'

// Banker collection screen: one screen, one action.
// Middleware confines banker-role users here; admins can visit too.
export default async function CollectPage() {
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, banker_id, full_name')
    .eq('id', user!.id)
    .single()

  // A banker login that isn't linked to a bankers row can't collect —
  // surface it clearly instead of failing on submit.
  if (profile?.role === 'banker' && !profile.banker_id) {
    return (
      <div style={{ padding: '48px 20px', textAlign: 'center' }}>
        <p style={{ color: 'var(--text)', fontWeight: 700, fontSize: 17 }}>Account not linked</p>
        <p style={{ color: 'var(--text-muted)', fontSize: 14, marginTop: 8 }}>
          This login isn&apos;t linked to a field officer record yet.
          Ask your admin to complete setup.
        </p>
      </div>
    )
  }

  const [{ data: clients, error: clientsError }, { data: banker }, { data: collected }] = await Promise.all([
    // Every active client, page by page: one request stops at 1,000
    // rows, and a banker must be able to find anyone in the book.
    fetchAll<ClientRow>((from, to) =>
      supabase
        .from('clients')
        .select('id, full_name, account_number, assigned_banker_id')
        .eq('is_active', true)
        .order('full_name')
        .order('id')
        .range(from, to)
    ),
    profile?.banker_id
      ? supabase.from('bankers').select('id, full_name').eq('id', profile.banker_id).single()
      : Promise.resolve({ data: null }),
    // Ids only: which of this banker's clients already have a
    // deposit today, whoever recorded it. Drives the route ticks.
    supabase.rpc('collected_today'),
  ])

  // A cut-short list looks complete to the banker; say so instead.
  if (clientsError) {
    return (
      <div style={{ padding: '48px 20px', textAlign: 'center' }}>
        <p style={{ color: 'var(--text)', fontWeight: 700, fontSize: 17 }}>Could not load the client list</p>
        <p style={{ color: 'var(--text-muted)', fontSize: 14, marginTop: 8 }}>
          {clientsError.message}. Check your connection and reload.
        </p>
      </div>
    )
  }

  return (
    <CollectForm
      clients={clients}
      collectedToday={((collected ?? []) as string[])}
      bankerId={profile?.banker_id ?? null}
      bankerName={banker?.full_name ?? profile?.full_name ?? 'Field officer'}
      isAdmin={profile?.role === 'admin' || !profile}
    />
  )
}

import { createClient } from '@/lib/supabase-server'
import DemoBar from '@/components/DemoBar'

// Renders the demo notice when the signed-in user belongs to the demo
// organization, and nothing otherwise. Row-level security only ever
// returns the caller's own organization, so no filter is needed.
export default async function DemoBanner() {
  const supabase = await createClient()
  const { data: org } = await supabase.from('organizations').select('is_demo').maybeSingle()
  if (!org?.is_demo) return null

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle()
  if (!profile) return null

  return <DemoBar role={profile.role === 'banker' ? 'banker' : 'admin'} />
}

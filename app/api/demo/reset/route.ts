import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase-server'
import { isDemoOrg, resetDemo, serviceClient } from '@/lib/demo-server'

// Loading a few thousand ledger rows one at a time takes a while.
export const maxDuration = 60

async function run() {
  const service = serviceClient()
  if (!service) {
    return NextResponse.json({ error: 'SUPABASE_SERVICE_ROLE_KEY is missing on this server.' }, { status: 501 })
  }
  try {
    return NextResponse.json({ ok: true, ...(await resetDemo(service)) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Reset failed' }, { status: 500 })
  }
}

// GET: the nightly schedule (vercel.json). Vercel sends the
// CRON_SECRET environment variable as a bearer token; without a
// matching token the request is refused, so nobody can trigger
// resets from outside.
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 401 })
  }
  return run()
}

// POST: a signed-in admin of a real organization can reset the demo
// by hand (first-time setup, or before showing it to someone).
// A demo visitor cannot.
export async function POST() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, org_id')
    .eq('id', user.id)
    .single()
  if (profile?.role !== 'admin' || user.is_anonymous) {
    return NextResponse.json({ error: 'Admins only' }, { status: 403 })
  }
  try {
    if (await isDemoOrg(supabase, profile.org_id)) {
      return NextResponse.json({ error: 'Not available inside the demo' }, { status: 403 })
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Check failed' }, { status: 500 })
  }
  return run()
}

import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase-server'
import { serviceClient } from '@/lib/demo-server'

// POST /api/demo/join  { role: 'admin' | 'banker' }
//
// Puts an anonymous visitor into the demo organization. The visitor
// signs in anonymously in the browser first, so every visitor has
// their own login and there is no shared demo password to leak.
// The database function refuses anything that is not an anonymous
// login, and never moves an account that belongs to a real union.
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  if (!user.is_anonymous) {
    return NextResponse.json({ error: 'The demo is only for demo visitors. Sign out first.' }, { status: 403 })
  }

  let role: unknown
  try {
    role = (await request.json())?.role
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  if (role !== 'admin' && role !== 'banker') {
    return NextResponse.json({ error: 'role must be "admin" or "banker"' }, { status: 400 })
  }

  const service = serviceClient()
  if (!service) {
    return NextResponse.json({ error: 'The demo is not configured on this server.' }, { status: 501 })
  }

  const { error } = await service.rpc('demo_join', { p_user: user.id, p_role: role })
  if (error) {
    const notReady = /not been set up|no (field officers|mobile bankers)|demo_join/i.test(error.message)
    return NextResponse.json(
      { error: notReady ? 'The demo is not ready yet. Please try again later.' : error.message },
      { status: notReady ? 503 : 400 }
    )
  }

  // Release any of today's seeded deposits whose time has come, so the
  // visitor walks into a union that is mid-way through its day.
  // Cosmetic: a failure here must not block the visitor.
  await service.rpc('demo_tick').then(() => null, () => null)

  return NextResponse.json({ role })
}

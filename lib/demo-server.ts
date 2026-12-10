import { createClient as createServiceClient, type SupabaseClient } from '@supabase/supabase-js'
import { buildDemoData, DEMO_ORG_NAME } from '@/scripts/demo-data.mjs'

// Server-only helpers for the public demo. Everything here uses the
// service key, and every database function it calls refuses to touch
// any organization except the one flagged is_demo (migration 012).

// Small enough to load well inside one serverless request.
// 250 members gives five officers, including the one whose entries look odd.
const DEMO_MEMBERS = 250
const DEMO_DAYS = 90
const LEDGER_CHUNK = 1500

export function serviceClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createServiceClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
}

/** Is this organization the public demo? Throws if it cannot tell. */
export async function isDemoOrg(supabase: SupabaseClient, orgId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('organizations')
    .select('is_demo')
    .eq('id', orgId)
    .single()
  if (error) throw new Error(`Could not check the organization: ${error.message}`)
  return data.is_demo === true
}

async function call<T>(service: SupabaseClient, fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await service.rpc(fn, args)
  if (error) throw new Error(`${fn}: ${error.message}`)
  return data as T
}

/**
 * Wipe the demo organization and fill it with fresh data that leads
 * up to today. History is loaded now; deposits for today and tomorrow
 * are parked and released as their time comes (demo_tick). Two days,
 * because the reset runs at 03:30 UTC: the hours after midnight belong
 * to a day the previous reset has to have planned already.
 */
export async function resetDemo(service: SupabaseClient, now = new Date()) {
  // Fixed seed: the field officers keep the same ids across resets,
  // so a visitor signed in as one is not cut off by the nightly reset.
  const data = buildDemoData({ members: DEMO_MEMBERS, days: DEMO_DAYS, today: now, planDays: 2 })

  await call(service, 'demo_reset_start', { p_name: DEMO_ORG_NAME })
  await call(service, 'demo_load_bankers', { p_rows: data.bankers })
  await call(service, 'demo_load_clients', { p_rows: data.clients })
  // In time order, a chunk at a time, so no single call runs long.
  for (let i = 0; i < data.transactions.length; i += LEDGER_CHUNK) {
    await call(service, 'demo_load_transactions', { p_rows: data.transactions.slice(i, i + LEDGER_CHUNK) })
  }
  await call(service, 'demo_load_transactions', { p_rows: data.upcoming, p_pending: true })
  await call(service, 'demo_tick')
  return call<Record<string, number>>(service, 'demo_reset_finish')
}

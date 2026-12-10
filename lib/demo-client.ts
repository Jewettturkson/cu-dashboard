import { createClient } from '@/lib/supabase-browser'

export type DemoRole = 'admin' | 'banker'

/**
 * Enter the demo as a manager or a field officer. Each visitor gets
 * their own anonymous login (no shared password); the server then
 * places that login in the demo organization.
 * Resolves with the page to go to, or throws a message fit to show.
 *
 * captchaToken is only needed when a new login has to be made (the
 * sign-in page); switching views reuses the login the visitor has.
 */
export async function enterDemo(role: DemoRole, captchaToken?: string): Promise<string> {
  const supabase = createClient()

  // Reuse this visitor's demo login if they already have one
  // (switching between the manager and field officer views).
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    const { error } = await supabase.auth.signInAnonymously(
      captchaToken ? { options: { captchaToken } } : undefined
    )
    if (error) {
      throw new Error(
        /rate limit|too many/i.test(error.message)
          ? 'Too many people are trying the demo from this network right now. Please try again in a few minutes.'
          : /fetch|network|failed to/i.test(error.message)
            ? 'Can’t reach the server right now. Check your connection and try again.'
            : /captcha/i.test(error.message)
              ? 'The security check did not pass. Please try again.'
              : 'The demo is not available right now.'
      )
    }
  }

  let res: Response
  try {
    res = await fetch('/api/demo/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    })
  } catch {
    throw new Error('Can’t reach the server right now. Check your connection and try again.')
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    // Don't leave a half-made login behind: it would only ever see
    // the "account isn't set up" message.
    if (!user) await supabase.auth.signOut()
    throw new Error(body?.error ?? 'The demo is not available right now.')
  }
  return role === 'banker' ? '/collect' : '/'
}

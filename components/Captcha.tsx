'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

// Cloudflare Turnstile, used only when NEXT_PUBLIC_TURNSTILE_SITE_KEY is set.
//
// Why it exists: the public demo gives every visitor an anonymous login, and
// without a check a script could create thousands of them. Supabase verifies
// the token on its side once "CAPTCHA protection" is switched on there, and
// at that point it expects a token on password sign-ins too, so the same
// token feeds both the demo buttons and the sign-in form.
//
// With no site key this is a no-op: nothing loads and nothing is required.

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ''
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface TurnstileApi {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string
      callback: (token: string) => void
      'expired-callback': () => void
      'error-callback': () => void
      appearance?: 'always' | 'execute' | 'interaction-only'
    }
  ) => string
  reset: (id: string) => void
  remove: (id: string) => void
}
declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

let scriptPromise: Promise<void> | null = null
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve()
  scriptPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script')
    s.src = SCRIPT_SRC
    s.async = true
    s.onload = () => resolve()
    s.onerror = () => {
      scriptPromise = null // allow a retry on the next mount
      reject(new Error('Turnstile failed to load'))
    }
    document.head.appendChild(s)
  })
  return scriptPromise
}

export interface CaptchaState {
  /** False when no site key is configured: callers skip the check entirely. */
  enabled: boolean
  /** The current single-use token, or null while the check is still running. */
  token: string | null
  /** True when the check could not load or run (blocked network, ad blocker). */
  failed: boolean
  /** Call after every sign-in attempt: a token can only be used once. */
  reset: () => void
  /** Place this once on the page. */
  widget: React.ReactNode
}

export const CAPTCHA_WAIT_MESSAGE = 'Still running the security check. Try again in a moment.'
export const CAPTCHA_FAILED_MESSAGE =
  'The security check could not load. Check your connection, turn off any content blocker for this page, and reload.'

export function useCaptcha(): CaptchaState {
  const enabled = SITE_KEY !== ''
  const box = useRef<HTMLDivElement>(null)
  const widgetId = useRef<string | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    loadScript().then(
      () => {
        if (cancelled || !box.current || !window.turnstile) return
        widgetId.current = window.turnstile.render(box.current, {
          sitekey: SITE_KEY,
          // Stays out of sight unless Cloudflare wants the visitor to tick a box.
          appearance: 'interaction-only',
          callback: t => { setToken(t); setFailed(false) },
          'expired-callback': () => setToken(null), // Turnstile then issues a fresh one
          'error-callback': () => { setToken(null); setFailed(true) },
        })
      },
      () => { if (!cancelled) setFailed(true) }
    )
    return () => {
      cancelled = true
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current)
      widgetId.current = null
    }
  }, [enabled])

  const reset = useCallback(() => {
    setToken(null)
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current)
  }, [])

  const widget = enabled ? (
    <div style={{ width: '100%', maxWidth: 440 }}>
      <div ref={box} style={{ display: 'flex', justifyContent: 'center' }} />
      {failed && (
        <div
          role="alert"
          style={{
            background: '#fff7ed',
            border: '1px solid #fed7aa',
            borderRadius: 8,
            padding: '10px 14px',
            color: 'var(--warning)',
            fontSize: 13,
            marginBottom: 16,
          }}
        >
          {CAPTCHA_FAILED_MESSAGE}
        </div>
      )}
    </div>
  ) : null

  return { enabled, token, failed, reset, widget }
}

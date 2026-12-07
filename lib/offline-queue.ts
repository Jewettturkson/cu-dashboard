// Offline deposit queue — IndexedDB-backed, idempotent by design.
// Each queued deposit carries a client-generated UUID as its primary
// key; if a sync retries after a flaky success, the database's
// unique constraint rejects the duplicate and we treat it as synced.
//
// A deposit leaves this queue in exactly two ways: the server has
// it, or a person deliberately removes it. If the server REFUSES a
// deposit (client deactivated, login no longer allowed, and so on)
// it stays here, marked rejected with the reason, and the collect
// screen shows it until someone deals with it. Cash was handed
// over for every row in this store; none may vanish quietly.

import type { SupabaseClient } from '@supabase/supabase-js'

export type QueuedDeposit = {
  id: string           // becomes transactions.id — the idempotency key
  client_id: string
  client_name?: string // for showing a rejected deposit to the banker
  banker_id: string | null
  amount: number
  type: 'deposit'
  method: 'cash' | 'momo'
  queued_at: string
  rejected_reason?: string // set once the server has refused it
}

export type QueueState = {
  waiting: number            // not yet sent, or will be retried
  rejected: QueuedDeposit[]  // refused by the server; needs a person
  needsSignIn: boolean       // sync is blocked until the banker signs in again
}

export const QUEUE_EVENT = 'cu-queue-changed'

const DB_NAME = 'cu-offline'
const STORE = 'deposits'

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(db => new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode)
    const req = fn(t.objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
}

export const queueDeposit = (d: QueuedDeposit) => tx('readwrite', s => s.add(d))
export const listQueued = () => tx<QueuedDeposit[]>('readonly', s => s.getAll() as IDBRequest<QueuedDeposit[]>)
export const removeQueued = (id: string) => tx('readwrite', s => s.delete(id))
const updateQueued = (d: QueuedDeposit) => tx('readwrite', s => s.put(d))

function summarize(all: QueuedDeposit[], needsSignIn = false): QueueState {
  const rejected = all.filter(d => d.rejected_reason)
  return { waiting: all.length - rejected.length, rejected, needsSignIn }
}

export async function getQueueState(): Promise<QueueState> {
  return summarize(await listQueued())
}

function announce(state: QueueState) {
  window.dispatchEvent(new CustomEvent<QueueState>(QUEUE_EVENT, { detail: state }))
}

/** Remove one deposit on a person's say-so (see the collect screen). */
export async function discardQueued(id: string): Promise<QueueState> {
  await removeQueued(id)
  const state = await getQueueState()
  announce(state)
  return state
}

type SyncError = { message: string; code?: string }

/**
 * What a failed sync attempt means:
 *  - 'retry'   the deposit never reached a decision (no signal, server
 *              trouble, rate limit). Leave it and try again later.
 *  - 'signin'  the login expired while offline. Same deposit will go
 *              through after signing in again.
 *  - 'rejected' the server looked at it and said no. Retrying alone
 *              will not help; a person has to see it.
 */
export function classifySyncError(error: SyncError, status: number, online: boolean): 'retry' | 'signin' | 'rejected' {
  if (status === 401 || error.code === 'PGRST301' || error.code === 'PGRST303' || /jwt/i.test(error.message)) {
    return 'signin'
  }
  if (!online || !status || status === 408 || status === 429 || status >= 500) return 'retry'
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(error.message)) return 'retry'
  return 'rejected'
}

/** Plain-language reason for the banker; the raw message is kept for the office. */
export function friendlySyncError(error: SyncError): string {
  if (error.code === '42501' || /row-level security/i.test(error.message)) {
    return 'This login is not allowed to record this deposit.'
  }
  if (error.code === '23503') return 'The client or field officer record no longer exists.'
  if (/different organization/i.test(error.message)) return 'This client belongs to a different credit union.'
  return error.message
}

let flushing: Promise<QueueState> | null = null

/**
 * Push queued deposits to the server and report what is left.
 * A duplicate-key error means an earlier attempt actually landed —
 * treated as success and removed from the queue. Rejected deposits
 * are retried on every flush too, so they clear on their own once
 * the office fixes whatever blocked them.
 */
export function flushQueue(supabase: SupabaseClient): Promise<QueueState> {
  // PWASetup and the collect screen can both ask at once; one run is enough.
  if (!flushing) {
    flushing = runFlush(supabase).finally(() => { flushing = null })
  }
  return flushing
}

async function runFlush(supabase: SupabaseClient): Promise<QueueState> {
  const pending = await listQueued()
  let needsSignIn = false

  for (const d of pending) {
    const { error, status } = await supabase.from('transactions').insert({
      id: d.id,
      client_id: d.client_id,
      banker_id: d.banker_id,
      amount: d.amount,
      type: d.type,
      method: d.method,
      // Dated when the cash changed hands, so it lands on the right
      // day's reconciliation. The database bounds this (migration
      // 011): never in the future, at most 7 days back.
      created_at: d.queued_at,
      notes: `Synced from offline (recorded ${new Date(d.queued_at).toLocaleString('en-GH')})`,
    })

    if (!error || error.code === '23505') {
      await removeQueued(d.id)
      continue
    }

    const kind = classifySyncError(error, status, navigator.onLine)
    if (kind === 'signin') {
      needsSignIn = true
      break // every remaining deposit would fail the same way
    }
    if (kind === 'rejected') {
      await updateQueued({ ...d, rejected_reason: friendlySyncError(error) })
    }
    // 'retry': leave it exactly as it is.
  }

  const state = summarize(await listQueued(), needsSignIn)
  announce(state)
  return state
}

// The rule under test: a deposit is only ever marked "rejected" when
// the server actually refused it. Anything that might be a passing
// problem must stay queued for another try.
import test from 'node:test'
import assert from 'node:assert/strict'
import { classifySyncError, friendlySyncError } from '../lib/offline-queue.ts'

test('no signal, timeouts and server trouble are retried', () => {
  assert.equal(classifySyncError({ message: 'TypeError: Failed to fetch' }, 0, false), 'retry')
  assert.equal(classifySyncError({ message: 'Failed to fetch' }, 0, true), 'retry')
  assert.equal(classifySyncError({ message: 'upstream timeout' }, 504, true), 'retry')
  assert.equal(classifySyncError({ message: 'Too many requests' }, 429, true), 'retry')
  assert.equal(classifySyncError({ message: 'Load failed' }, 400, true), 'retry')
})

test('an expired login asks for sign-in instead of rejecting the deposit', () => {
  assert.equal(classifySyncError({ message: 'JWT expired', code: 'PGRST303' }, 401, true), 'signin')
  assert.equal(classifySyncError({ message: 'invalid JWT' }, 403, true), 'signin')
})

test('a refusal by the database is surfaced as rejected', () => {
  const rls = { message: 'new row violates row-level security policy for table "transactions"', code: '42501' }
  assert.equal(classifySyncError(rls, 403, true), 'rejected')
  assert.equal(friendlySyncError(rls), 'This login is not allowed to record this deposit.')

  const fk = { message: 'insert or update on table "transactions" violates foreign key constraint', code: '23503' }
  assert.equal(classifySyncError(fk, 409, true), 'rejected')

  const org = { message: 'Client belongs to a different organization', code: 'P0001' }
  assert.equal(classifySyncError(org, 400, true), 'rejected')
  assert.equal(friendlySyncError(org), 'This client belongs to a different credit union.')
})

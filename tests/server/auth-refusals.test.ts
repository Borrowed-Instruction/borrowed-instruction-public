// How the API reads an error from Supabase Auth: a refusal it answered with (its status), or
// anything else (nothing), which the API throws so nobody is signed out because Auth had a bad
// minute. Every kind of error the client makes, fed through directly.
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
  AuthWeakPasswordError,
} from '@supabase/auth-js'
import { describe, expect, it } from 'vitest'
import { refusalStatus } from '../../src/server/auth/supabase-auth.js'

describe('refusalStatus', () => {
  it.each([
    ['a wrong password (400)', new AuthApiError('Invalid login credentials', 400, 'invalid_credentials'), 400],
    ['a session that ended (403)', new AuthApiError('Session not found', 403, 'session_not_found'), 403],
    ['too many tries (429)', new AuthApiError('Rate limit', 429, 'over_request_rate_limit'), 429],
    ['a missing session (400)', new AuthSessionMissingError(), 400],
    ['a weak password (422)', new AuthWeakPasswordError('Weak', 422, ['length']), 422],
  ])('reads the status of %s', (_case, error, status) => {
    expect(refusalStatus(error)).toBe(status)
  })

  it.each([
    ['a failed fetch', new AuthRetryableFetchError('fetch failed', 0)],
    ['Auth down (503)', new AuthRetryableFetchError('Service Unavailable', 503)],
    ['an error Auth can\'t explain', new AuthUnknownError('Unknown', new Error('x'))],
    ['a plain error', new Error('boom')],
    ['an object posing as a refusal', { status: 401, message: 'not really from Auth' }],
  ])('reads nothing from %s, so the API throws it', (_case, error) => {
    expect(refusalStatus(error)).toBeUndefined()
  })
})

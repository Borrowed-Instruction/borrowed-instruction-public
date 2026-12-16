// Signing in and out, and asking for a password reset. Sign-in, sign-out and confirm are the only
// routes that may set the session cookies (signsIn), and they never see a token: the session step
// (auth/session.ts) holds them. In the alpha, accounts come only from invites sent from Supabase's
// dashboard (decided 2026-11-28), so there's no sign-up route.
import { confirmInput, resetInput, signInInput, type ResetResponse } from '../../shared/auth.js'
import { ApiError } from '../errors.js'
import { defineRoute } from './define-route.js'

export const signIn = defineRoute({
  method: 'POST',
  path: '/api/auth/sign-in',
  caller: 'visitor',
  signsIn: true,
  input: signInInput,
  handler: async ({ input, signIn }) => {
    // One answer for a wrong password, an unknown email and an unconfirmed one, so nobody can use
    // this to learn who has an account.
    if (!(await signIn.withPassword(input.email, input.password))) {
      throw new ApiError(400, 'The email or password is wrong.')
    }
    return { signedIn: true }
  },
})

export const signOut = defineRoute({
  method: 'POST',
  path: '/api/auth/sign-out',
  caller: 'visitor',
  signsIn: true,
  handler: async ({ signIn }) => {
    await signIn.signOut()
    return { signedIn: false }
  },
})

/**
 * Every email link opens BI's /confirm page with a token after the #. The page's button sends it
 * here, so an email scanner that opens links can't use it up.
 */
export const confirm = defineRoute({
  method: 'POST',
  path: '/api/auth/confirm',
  caller: 'visitor',
  signsIn: true,
  input: confirmInput,
  handler: async ({ input, signIn }) => {
    if (!(await signIn.withEmailLink(input.tokenHash, input.type))) {
      throw new ApiError(400, 'This link has run out or was already used.')
    }
    return { signedIn: true }
  },
})

/**
 * Emails a password-reset link, if the address has an account. The answer is always the same, and
 * sent before Supabase Auth is asked, so nobody can learn from it who has an account. The link opens
 * BI's /confirm page, which signs the person in and asks for a new password (PATCH /api/me).
 */
export const reset = defineRoute({
  method: 'POST',
  path: '/api/auth/reset',
  caller: 'visitor',
  resetsPasswords: true,
  input: resetInput,
  handler: ({ input, passwordReset }): ResetResponse => {
    passwordReset.request(input.email)
    return { requested: true }
  },
})

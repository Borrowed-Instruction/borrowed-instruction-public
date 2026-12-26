// Signing in and out, and asking for a password reset. Sign-in, its code, sign-out and confirm are the
// only routes that may set the session cookies (signsIn), and they never see a token: the session step
// (auth/session.ts) holds them. In the alpha, accounts come only from invites sent from Supabase's
// dashboard (decided 2026-11-28), so there's no sign-up route.
import { codeInput, confirmInput, resetInput, signInInput, type ResetResponse, type SignInResponse, type SignOutResponse } from '../../shared/auth.js'
import { ApiError, wrongCode } from '../errors.js'
import { defineRoute } from './define-route.js'

const answerTo = (result: 'signed-in' | 'code-needed'): SignInResponse =>
  result === 'signed-in' ? { signedIn: true } : { signedIn: false, codeNeeded: true }

export const signIn = defineRoute({
  method: 'POST',
  path: '/api/auth/sign-in',
  caller: 'visitor',
  signsIn: true,
  input: signInInput,
  handler: async ({ input, signIn }): Promise<SignInResponse> => {
    // One answer for a wrong password, an unknown email and an unconfirmed one, so nobody can use
    // this to learn who has an account.
    const result = await signIn.withPassword(input.email, input.password)
    if (result === 'wrong') throw new ApiError(400, 'The email or password is wrong.')
    return answerTo(result)
  },
})

/**
 * The code from the person's authenticator app, after their password or their email link: only then
 * are they signed in. A moderator or founder gives another here once their last is too old for their
 * role. Tries are counted in the database, right or wrong.
 */
export const code = defineRoute({
  method: 'POST',
  path: '/api/auth/code',
  caller: 'visitor',
  signsIn: true,
  input: codeInput,
  handler: async ({ input, signIn }): Promise<SignInResponse> => {
    const result = await signIn.withCode(input.code)
    if (result === 'wrong') throw new ApiError(400, wrongCode)
    if (result === 'signed-out') throw new ApiError(401, 'Sign in again, then give a new code.')
    if (result === 'not-on') throw new ApiError(409, 'Two-factor sign-in is off for this account.')
    return answerTo(result)
  },
})

export const signOut = defineRoute({
  method: 'POST',
  path: '/api/auth/sign-out',
  caller: 'visitor',
  signsIn: true,
  handler: async ({ signIn }): Promise<SignOutResponse> => {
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
  handler: async ({ input, signIn }): Promise<SignInResponse> => {
    const result = await signIn.withEmailLink(input.tokenHash, input.type)
    if (result === 'wrong') throw new ApiError(400, 'This link has run out or was already used.')
    return answerTo(result)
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

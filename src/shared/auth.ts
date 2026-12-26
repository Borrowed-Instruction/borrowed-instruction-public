// What the sign-in routes accept. The API checks every request against these; the browser can use
// them to check a form before sending it.
import { z } from 'zod'

export const signInInput = z.object({
  email: z.email().max(320),
  // Supabase Auth decides what a good password is. This only stops absurd sizes.
  password: z.string().min(1).max(256),
})

/** What POST /api/auth/reset accepts. Its answer is the same whether or not the address has an account. */
export const resetInput = z.object({
  email: z.email().max(320),
})

/** What POST /api/auth/reset answers, always. */
export type ResetResponse = { requested: true }

/** The email links the API accepts. Sign-up and email-change links join when those flows exist. */
export const emailLinkTypes = ['invite', 'recovery'] as const

export const confirmInput = z.object({
  // From the link's address, after the #: Supabase Auth's one-time token hash.
  tokenHash: z.string().regex(/^[A-Za-z0-9_-]{8,256}$/),
  type: z.enum(emailLinkTypes),
})

/** A code from an authenticator app, as people type it: with or without a space in the middle. */
export const typedCode = z
  .string()
  .max(32)
  .transform((value) => value.replace(/\s+/g, ''))
  .pipe(z.string().regex(/^[0-9]{6}$/, 'A code is six digits.'))

/** What POST /api/auth/code, and PUT and DELETE /api/me/two-factor, accept. */
export const codeInput = z.strictObject({ code: typedCode })

/**
 * What the sign-in routes answer. codeNeeded: the password or the link was right, but the person has
 * an authenticator app on, and isn't signed in until POST /api/auth/code gets its code.
 */
export type SignInResponse = { signedIn: true } | { signedIn: false; codeNeeded: true }

/** What POST /api/auth/sign-out answers. */
export type SignOutResponse = { signedIn: false }

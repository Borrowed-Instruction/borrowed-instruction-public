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

/** What GET /api/me and the sign-in routes answer. More fields join with accounts. */
export type SignedInState = { signedIn: boolean }

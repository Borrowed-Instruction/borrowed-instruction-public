// The signed-in person's account, as the browser sees it: only to draw the screen. Nothing the
// browser says about itself is trusted; the API and the database decide.
import { z } from 'zod'

export const roles = ['curator', 'moderator', 'editor', 'admin'] as const
export const statuses = ['active', 'limited', 'suspended', 'deleted'] as const

/** What a username is: lowercase letters and digits, 3 to 24, starting with a letter. The database's rule too. */
export const handlePattern = /^[a-z][a-z0-9]{2,23}$/

export const accountSchema = z.object({
  /** The username, such as mei27: drawn at random, or typed. */
  handle: z.string().regex(handlePattern),
  role: z.enum(roles),
  status: z.enum(statuses),
})

export type Account = z.infer<typeof accountSchema>

/** What GET /api/me answers: the account, and how many changes in Activity they haven't seen (up to 99). */
export type MeResponse = { signedIn: true; activityUnseen: number } & Account

/** What POST /api/me/handle answers: the new random username. */
export type NewHandleResponse = { handle: string }

/**
 * A username as someone types it: spaces at the ends dropped, capitals made lowercase (decided
 * 2026-11-28). The database checks the shape again, and whether it's free, kept back or given up.
 */
const handleRule = 'A username is 3 to 24 letters and digits, starting with a letter.'

export const typedHandle = z.string().max(64, handleRule).trim().toLowerCase().regex(handlePattern, handleRule)

/**
 * Passwords: at least 12 characters (decided 2026-11-28; Supabase's minimum_password_length is the
 * same, in supabase/config.toml and each project's Auth settings), and at most 72 bytes, which is
 * all Supabase Auth takes.
 */
export const passwordRules = { minCharacters: 12, maxBytes: 72 } as const

export const newPassword = z
  .string()
  .refine((value) => [...value].length >= passwordRules.minCharacters, `A password needs at least ${passwordRules.minCharacters} characters.`)
  .refine((value) => new TextEncoder().encode(value).byteLength <= passwordRules.maxBytes, 'That password is too long.')

/**
 * What PATCH /api/me accepts, one change at a time: a typed username; or a new password with the
 * current one; or a new password alone, which only a session that has just come from an invite or
 * reset link may set (the database decides: private.signed_in_by_email_link).
 */
export const updateMeInput = z.union([
  z.strictObject({ handle: typedHandle }),
  z.strictObject({ password: newPassword, currentPassword: z.string().min(1).max(256) }),
  z.strictObject({ password: newPassword }),
])

export type UpdateMeInput = z.input<typeof updateMeInput>

/** What PATCH /api/me answers: the username now, for a username; that it changed, for a password. */
export type UpdateMeResponse = { handle: string } | { passwordSet: true }

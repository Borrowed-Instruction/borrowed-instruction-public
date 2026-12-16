import { newPassword } from '../../../shared/account'

/** What's wrong with a new password and its repeat, as the API's own rules say, or null. The API checks again. */
export function passwordProblem(password: string, again: string): string | null {
  const checked = newPassword.safeParse(password)
  if (!checked.success) return checked.error.issues[0]?.message ?? 'Choose another password.'
  if (password !== again) return 'The two passwords don\'t match.'
  return null
}

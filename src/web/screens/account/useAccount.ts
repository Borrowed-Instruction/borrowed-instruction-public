import { useCallback, useEffect, useState } from 'react'
import type { Account } from '../../../shared/account'
import { accountApi, ApiError } from '../../api'

/** Who is signed in, as GET /api/me says, only to draw the screen. The API decides everything else. */
export type AccountState =
  | { readonly state: 'loading' }
  | { readonly state: 'signedOut' }
  /** activityUnseen: changes in Activity they haven't seen, for the count on ≡ (pull request 22). */
  | { readonly state: 'signedIn'; readonly account: Account; readonly activityUnseen: number }

/**
 * Asks the API who is signed in, and again whenever reload is called (after signing in or out).
 * activitySeen takes the count on ≡ away once Activity's newest rows have been marked seen.
 */
export function useAccount(): { account: AccountState; reload: () => void; changed: (account: Account) => void; activitySeen: () => void } {
  const [account, setAccount] = useState<AccountState>({ state: 'loading' })
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    accountApi.me({ signal: controller.signal }).then(
      ({ handle, role, status, twoFactor, roleReady, activityUnseen }) => {
        if (!controller.signal.aborted)
          setAccount({ state: 'signedIn', account: { handle, role, status, twoFactor, roleReady }, activityUnseen: Number.isSafeInteger(activityUnseen) ? activityUnseen : 0 })
      },
      () => {
        // A 401 is nobody signed in, or someone who hasn't given their code yet. Anything else (BI can't be reached) is drawn the same way: the
        // Login panel then says what's wrong.
        if (!controller.signal.aborted) setAccount({ state: 'signedOut' })
      },
    )
    return () => controller.abort()
  }, [asked])

  const reload = useCallback(() => setAsked((n) => n + 1), [])
  const changed = useCallback(
    (next: Account) => setAccount((was) => ({ state: 'signedIn', account: next, activityUnseen: was.state === 'signedIn' ? was.activityUnseen : 0 })),
    [],
  )
  const activitySeen = useCallback(() => setAccount((was) => (was.state === 'signedIn' ? { ...was, activityUnseen: 0 } : was)), [])
  return { account, reload, changed, activitySeen }
}

/** The API's plain message, or a line for when it couldn't be reached. */
export function problemWith(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return 'BI can\'t be reached right now. Try again in a moment.'
}

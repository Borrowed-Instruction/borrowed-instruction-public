import type { MeResponse, NewHandleResponse, UpdateMeResponse } from '../../shared/account.js'
import { startTwoFactorInput, updateMeInput, type TwoFactorResponse, type TwoFactorSetup } from '../../shared/account.js'
import { codeInput } from '../../shared/auth.js'
import { drawNewHandle, handleNotAvailable, myAccount, setMyHandle, signedInByEmailLink, tooManyDraws } from '../data/account.js'
import { unseenActivity } from '../data/activity.js'
import { ApiError, wrongCode } from '../errors.js'
import { defineRoute } from './define-route.js'

/**
 * The caller's username, role, status and two-factor sign-in, only so the browser can draw the screen,
 * and how many changes in Activity they haven't seen (pull request 22). Nothing the browser says about itself is
 * trusted. Supabase Auth has just said the session is live; the database checks it again, from its
 * own copy of the sessions, and refuses a deleted account.
 */
export const me = defineRoute({
  method: 'GET',
  path: '/api/me',
  caller: 'curator',
  handler: async ({ db }): Promise<MeResponse> => {
    const found = await db.asUser(async (tx) => {
      const account = await myAccount(tx)
      return account === null ? null : { account, activityUnseen: await unseenActivity(tx) }
    })
    if (found === null) throw new ApiError(401, 'Sign in first.')
    return { signedIn: true, ...found.account, activityUnseen: found.activityUnseen }
  },
})

// The database's refusals of a new username, as people read them. Its own messages are never passed on.
function usernameRefusal(error: unknown): never {
  const code = (error as { code?: unknown }).code
  if (code === tooManyDraws) throw new ApiError(429, 'That\'s enough username changes for today. Try again tomorrow.')
  if (code === handleNotAvailable) throw new ApiError(409, 'That username isn\'t available. Try another.')
  if (code === '22023') throw new ApiError(400, 'A username is 3 to 24 letters and digits, starting with a letter.')
  if (code === '42501') throw new ApiError(403, 'You can\'t change your username right now.')
  throw error
}

/**
 * Draws a new random username for the caller. A name given up is never given to anyone else. Three
 * changes a day at most, drawn or typed.
 */
export const drawHandle = defineRoute({
  method: 'POST',
  path: '/api/me/handle',
  caller: 'curator',
  handler: async ({ db }): Promise<NewHandleResponse> => {
    try {
      return { handle: await db.asUser(drawNewHandle) }
    } catch (error) {
      return usernameRefusal(error)
    }
  },
})

/**
 * Changes one thing about the caller's account (decided 2026-11-28):
 * - a typed username: the database's rule, a few names kept back, three changes a day with drawing
 * - a new password with the current one, which Supabase Auth checks
 * - a new password alone, only from a session an invite or reset link made in the last hour (the
 *   database decides): an invited person has no password yet, and someone resetting has forgotten it
 *
 * Setting a password ends the person's other sessions (Supabase Auth does), and keeps this one.
 * Changing the email address isn't in the alpha: Sahor or Justin change it in Supabase's dashboard.
 */
export const updateMe = defineRoute({
  method: 'PATCH',
  path: '/api/me',
  caller: 'curator',
  setsPassword: true,
  input: updateMeInput,
  handler: async ({ db, input, password }): Promise<UpdateMeResponse> => {
    if ('handle' in input) {
      try {
        return { handle: await db.asUser((tx) => setMyHandle(tx, input.handle)) }
      } catch (error) {
        return usernameRefusal(error)
      }
    }

    if ('currentPassword' in input) {
      if (!(await password.isCurrent(input.currentPassword))) throw new ApiError(400, 'Your current password is wrong.')
    } else if (!(await db.asUser(signedInByEmailLink))) {
      throw new ApiError(403, 'Type your current password too.')
    }

    const result = await password.set(input.password)
    if (result === 'same') throw new ApiError(400, 'That\'s already your password.')
    if (result === 'weak') throw new ApiError(400, 'Choose a longer password: at least 12 characters.')
    if (result === 'refused') throw new ApiError(401, 'Sign in again, then try once more.')
    return { passwordSet: true }
  },
})

/**
 * Two-factor sign-in with an authenticator app (pull request 28), for anyone who wants it; a moderator
 * or founder must have it. Three steps, all by the signed-in person for themselves:
 * - POST, with their current password: a new key and its QR code, answered once and never kept by BI.
 *   Nothing changes until a code from the app is given.
 * - PUT, with that code: it's on. Supabase Auth ends their other sessions, which gave no code.
 * - DELETE, with a code: it's off. Refused while they hold a role.
 */
export const startTwoFactor = defineRoute({
  method: 'POST',
  path: '/api/me/two-factor',
  caller: 'curator',
  managesTwoFactor: true,
  input: startTwoFactorInput,
  handler: async ({ input, password, twoFactor }): Promise<TwoFactorSetup> => {
    if (!(await password.isCurrent(input.currentPassword))) throw new ApiError(400, 'Your current password is wrong.')
    const setup = await twoFactor.start()
    if (setup === 'already-on') throw new ApiError(409, 'Two-factor sign-in is already on.')
    return { key: setup.key, qr: setup.qr === null ? null : [...setup.qr] }
  },
})

export const turnOnTwoFactor = defineRoute({
  method: 'PUT',
  path: '/api/me/two-factor',
  caller: 'curator',
  managesTwoFactor: true,
  input: codeInput,
  handler: async ({ input, twoFactor }): Promise<TwoFactorResponse> => {
    const result = await twoFactor.turnOn(input.code)
    if (result === 'wrong') throw new ApiError(400, wrongCode)
    if (result === 'not-started') throw new ApiError(409, 'Start again: that setup is no longer waiting.')
    return { twoFactor: true }
  },
})

export const turnOffTwoFactor = defineRoute({
  method: 'DELETE',
  path: '/api/me/two-factor',
  caller: 'curator',
  managesTwoFactor: true,
  input: codeInput,
  handler: async ({ db, input, twoFactor }): Promise<TwoFactorResponse> => {
    const account = await db.asUser(myAccount)
    if (account === null) throw new ApiError(401, 'Sign in first.')
    if (account.role !== 'curator') throw new ApiError(403, 'Your role needs two-factor sign-in, so it stays on.')
    const result = await twoFactor.turnOff(input.code)
    if (result === 'wrong') throw new ApiError(400, wrongCode)
    if (result === 'not-on') throw new ApiError(409, 'Two-factor sign-in is already off.')
    return { twoFactor: false }
  },
})

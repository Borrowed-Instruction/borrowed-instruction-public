// The session step. It reads BI's two session cookies, asks Supabase Auth whether they're still good,
// swaps them for new ones when the access token has run out, and takes away cookies that no longer
// work. It decides nothing about permissions: the route's caller (app.ts) and the database do.
//
// Only routes that need the signed-in person, and the routes that sign people in and out, run it.
// Every other route never reads cookies, so its answer can't depend on who asks.
//
// Someone with an authenticator app gives a code after their password or their email link. Until they
// have, the session counts as signed out, here and in the database: only the code can be given.
import type { VerifiedSession } from '../db/database.js'
import { ApiError } from '../errors.js'
import { clearedCookies, readSessionCookies, sessionCookies } from './cookies.js'
import { owesCode, type Auth, type AuthenticatorSetup, type CheckedSession, type EmailLinkType, type PasswordResult, type SignedIn } from './supabase-auth.js'

/** 'code-needed': right, but the person has an authenticator app on, and isn't signed in until its code is given. */
export type SignInResult = 'signed-in' | 'code-needed' | 'wrong'

/** 'signed-out': there's no live session to give a code for. 'not-on': the person has no authenticator app. */
export type CodeResult = 'signed-in' | 'wrong' | 'signed-out' | 'not-on'

/**
 * What a route that signs people in or out may do. It never sees a token. Signing in over a session
 * the browser already holds ends that session in Supabase Auth, whoever it belonged to.
 */
export type SessionControls = {
  /** 'wrong': the email or password is. */
  withPassword(email: string, password: string): Promise<SignInResult>
  /** 'wrong': the link has run out or was already used. */
  withEmailLink(tokenHash: string, type: EmailLinkType): Promise<SignInResult>
  /**
   * Gives the code from the authenticator app, after a password or a link; or again, for a moderator or
   * founder whose last one is too old. Each try is counted first, right or wrong.
   */
  withCode(code: string): Promise<CodeResult>
  /** Ends this session in Supabase Auth, if there is one, and clears the cookies. */
  signOut(): Promise<void>
}

/** What the route that changes passwords may do, for the signed-in person only. It never sees a token. */
export type PasswordControls = {
  /** Whether this is the signed-in person's password. Supabase Auth checks it, and limits the tries. */
  isCurrent(password: string): Promise<boolean>
  /** Sets a new password. Supabase Auth ends the person's other sessions, and keeps this one. */
  set(password: string): Promise<PasswordResult>
}

/** What the route that turns two-factor sign-in on and off may do, for the signed-in person only. It never sees a token. */
export type TwoFactorControls = {
  /** Begins adding an authenticator app, clearing one begun before and never finished. Nothing changes until turnOn. */
  start(): Promise<AuthenticatorSetup | 'already-on'>
  /** Turns on the app that was begun, with its first code. 'not-started': there's none waiting. */
  turnOn(code: string): Promise<'on' | 'wrong' | 'not-started'>
  /** Takes the app off, with a code from it. The person stays signed in here. */
  turnOff(code: string): Promise<'off' | 'wrong' | 'not-on'>
}

export type SessionStep = {
  /**
   * The signed-in person, checked with Supabase Auth, or null: nobody, or someone who still owes a
   * code. Checks once per request.
   */
  current(): Promise<VerifiedSession | null>
  readonly controls: SessionControls
  readonly password: PasswordControls
  readonly twoFactor: TwoFactorControls
}

type Live = CheckedSession & { readonly accessToken: string }

/**
 * setCookies collects the cookies to send; app.ts adds them to whatever it answers. countCodeTry counts
 * one try at a code in the database, and throws once there have been too many: Auth limits tries per
 * visitor's address, never per account.
 */
export function sessionFor(
  cookieHeader: string | undefined,
  auth: Auth,
  setCookies: string[],
  countCodeTry: (session: VerifiedSession) => Promise<void>,
): SessionStep {
  const cookies = readSessionCookies(cookieHeader)
  let checked: Promise<Live | null> | undefined

  const keep = (signedIn: SignedIn) => setCookies.splice(0, setCookies.length, ...sessionCookies(signedIn.tokens))
  const forget = () => setCookies.splice(0, setCookies.length, ...clearedCookies())

  async function check(): Promise<Live | null> {
    if (cookies.access !== undefined) {
      const found = await auth.verify(cookies.access)
      if (found !== null) return { ...found, accessToken: cookies.access }
    }
    // The access token has run out (the browser drops its cookie when it does) or no longer works:
    // swap the refresh token for new ones. Supabase Auth refuses one from a session that has ended.
    if (cookies.refresh !== undefined) {
      const signedIn = await auth.refresh(cookies.refresh)
      if (signedIn !== null) {
        keep(signedIn)
        return { session: signedIn.session, twoFactor: signedIn.twoFactor, accessToken: signedIn.tokens.accessToken }
      }
    }
    // Take away cookies that don't work, so the browser stops sending them.
    if (cookies.access !== undefined || cookies.refresh !== undefined || cookies.broken) forget()
    return null
  }

  // The session in the cookies, if it's live, whether or not it owes a code.
  const live = () => (checked ??= check())

  // The signed-in person's session: live, and owing nothing.
  const signedInSession = async (): Promise<Live | null> => {
    const session = await live()
    return session === null || owesCode(session) ? null : session
  }

  // Counts the try, then asks Auth. A right code's new tokens go in the cookies.
  async function giveCode(from: Live, factor: string, code: string): Promise<SignedIn | 'wrong' | 'refused'> {
    await countCodeTry(from.session)
    const answer = await auth.giveCode(from.accessToken, factor, code)
    if (typeof answer !== 'string') keep(answer)
    return answer
  }

  // The session the browser held before signing in again, if it still works.
  const held = async (): Promise<Live | null> =>
    cookies.access !== undefined || cookies.refresh !== undefined ? live() : null

  // Signing in over another session ends that one, so a shared browser never keeps two accounts'
  // sessions alive, and someone sent another person's link doesn't stay signed in as themselves
  // elsewhere. If Auth can't end it, the new session still stands: the old one runs out by itself.
  async function replace(before: Live | null, signedIn: SignedIn): Promise<void> {
    keep(signedIn)
    if (before === null || before.session.sessionId === signedIn.session.sessionId) return
    try {
      await auth.signOut(before.accessToken)
    } catch (error) {
      console.error('[auth] couldn\'t end the session signed in over:', error instanceof Error ? error.message : error)
    }
  }

  return {
    current: async () => (await signedInSession())?.session ?? null,

    controls: {
      async withPassword(email, password) {
        const before = await held()
        const signedIn = await auth.signInWithPassword(email, password)
        if (signedIn === null) return 'wrong'
        await replace(before, signedIn)
        return owesCode(signedIn) ? 'code-needed' : 'signed-in'
      },

      async withEmailLink(tokenHash, type) {
        const before = await held()
        const signedIn = await auth.verifyEmailLink(tokenHash, type)
        if (signedIn === null) return 'wrong'
        await replace(before, signedIn)
        return owesCode(signedIn) ? 'code-needed' : 'signed-in'
      },

      async withCode(code) {
        const session = await live()
        if (session === null) return 'signed-out'
        if (session.twoFactor.on === null) return 'not-on'
        const answer = await giveCode(session, session.twoFactor.on, code)
        if (answer === 'refused') return 'signed-out'
        return answer === 'wrong' ? 'wrong' : 'signed-in'
      },

      async signOut() {
        try {
          const session = await live()
          if (session !== null) await auth.signOut(session.accessToken)
        } finally {
          // The browser forgets the session even if Supabase Auth couldn't be reached. The answer
          // is then an error, so the screen can say the session may still be live elsewhere.
          forget()
        }
      },
    },

    password: {
      async isCurrent(password) {
        const session = await signedInSession()
        return session === null ? false : auth.isPassword(session.accessToken, password)
      },

      async set(password) {
        const session = await signedInSession()
        return session === null ? 'refused' : auth.setPassword(session.accessToken, password)
      },
    },

    twoFactor: {
      async start() {
        const session = await signedInSession()
        if (session === null) throw new ApiError(401, 'Sign in first.')
        if (session.twoFactor.on !== null) return 'already-on'
        // Auth refuses a second one with the same name, so one that was never finished goes first.
        for (const factor of session.twoFactor.unfinished) await auth.removeAuthenticator(session.accessToken, factor)
        const setup = await auth.startAuthenticator(session.accessToken)
        if (setup === 'refused') throw new ApiError(409, 'That didn\'t work. Try again.')
        return setup
      },

      async turnOn(code) {
        const session = await signedInSession()
        const [begun] = session?.twoFactor.unfinished ?? []
        if (session === null || session.twoFactor.on !== null || begun === undefined) return 'not-started'
        const answer = await giveCode(session, begun, code)
        if (answer === 'refused') return 'not-started'
        return answer === 'wrong' ? 'wrong' : 'on'
      },

      async turnOff(code) {
        const session = await signedInSession()
        const on = session?.twoFactor.on ?? null
        if (session === null || on === null) return 'not-on'
        const answer = await giveCode(session, on, code)
        if (answer === 'refused') return 'not-on'
        if (answer === 'wrong') return 'wrong'
        if (!(await auth.removeAuthenticator(answer.tokens.accessToken, on))) throw new Error('Supabase Auth kept an authenticator app it was asked to remove.')
        return 'off'
      },
    },
  }
}

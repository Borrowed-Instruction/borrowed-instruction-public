// The session step. It reads BI's two session cookies, asks Supabase Auth whether they're still good,
// swaps them for new ones when the access token has run out, and takes away cookies that no longer
// work. It decides nothing about permissions: the route's caller (app.ts) and the database do.
//
// Only routes that need the signed-in person, and the routes that sign people in and out, run it.
// Every other route never reads cookies, so its answer can't depend on who asks.
import type { VerifiedSession } from '../db/database.js'
import { clearedCookies, readSessionCookies, sessionCookies } from './cookies.js'
import type { Auth, EmailLinkType, PasswordResult, SignedIn } from './supabase-auth.js'

/**
 * What a route that signs people in or out may do. It never sees a token. Signing in over a session
 * the browser already holds ends that session in Supabase Auth, whoever it belonged to.
 */
export type SessionControls = {
  /** False if the email or password is wrong. */
  withPassword(email: string, password: string): Promise<boolean>
  /** False if the link has run out or was already used. */
  withEmailLink(tokenHash: string, type: EmailLinkType): Promise<boolean>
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

export type SessionStep = {
  /** The signed-in person, checked with Supabase Auth, or null. Checks once per request. */
  current(): Promise<VerifiedSession | null>
  readonly controls: SessionControls
  readonly password: PasswordControls
}

type Live = { readonly session: VerifiedSession; readonly accessToken: string }

/** setCookies collects the cookies to send; app.ts adds them to whatever it answers. */
export function sessionFor(cookieHeader: string | undefined, auth: Auth, setCookies: string[]): SessionStep {
  const cookies = readSessionCookies(cookieHeader)
  let checked: Promise<Live | null> | undefined

  const keep = (signedIn: SignedIn) => setCookies.splice(0, setCookies.length, ...sessionCookies(signedIn.tokens))
  const forget = () => setCookies.splice(0, setCookies.length, ...clearedCookies())

  async function check(): Promise<Live | null> {
    if (cookies.access !== undefined) {
      const session = await auth.verify(cookies.access)
      if (session !== null) return { session, accessToken: cookies.access }
    }
    // The access token has run out (the browser drops its cookie when it does) or no longer works:
    // swap the refresh token for new ones. Supabase Auth refuses one from a session that has ended.
    if (cookies.refresh !== undefined) {
      const signedIn = await auth.refresh(cookies.refresh)
      if (signedIn !== null) {
        keep(signedIn)
        return { session: signedIn.session, accessToken: signedIn.tokens.accessToken }
      }
    }
    // Take away cookies that don't work, so the browser stops sending them.
    if (cookies.access !== undefined || cookies.refresh !== undefined || cookies.broken) forget()
    return null
  }

  const live = () => (checked ??= check())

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
    current: async () => (await live())?.session ?? null,

    controls: {
      async withPassword(email, password) {
        const before = await held()
        const signedIn = await auth.signInWithPassword(email, password)
        if (signedIn === null) return false
        await replace(before, signedIn)
        return true
      },

      async withEmailLink(tokenHash, type) {
        const before = await held()
        const signedIn = await auth.verifyEmailLink(tokenHash, type)
        if (signedIn === null) return false
        await replace(before, signedIn)
        return true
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
        const session = await live()
        return session === null ? false : auth.isPassword(session.accessToken, password)
      },

      async set(password) {
        const session = await live()
        return session === null ? 'refused' : auth.setPassword(session.accessToken, password)
      },
    },
  }
}

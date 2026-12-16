// The API's only link to Supabase Auth, and the only file that imports its client (lint enforces
// it). Supabase Auth checks every password, email link and token; this file passes on its answers.
// Tokens stay inside src/server/auth: routes get yes or no, and the cookies carry the tokens.
import { GoTrueClient, isAuthError, isAuthRetryableFetchError, type Session } from '@supabase/auth-js'
import type { emailLinkTypes } from '../../shared/auth.js'
import type { VerifiedSession } from '../db/database.js'
import { ApiError } from '../errors.js'

export type EmailLinkType = (typeof emailLinkTypes)[number]

export type Tokens = {
  readonly accessToken: string
  readonly refreshToken: string
  /** Seconds until the access token runs out. */
  readonly expiresIn: number
}

export type SignedIn = { readonly tokens: Tokens; readonly session: VerifiedSession }

/** Each answers null when Supabase Auth says no. If Auth can't be reached, they throw. */
export type Auth = {
  signInWithPassword(email: string, password: string): Promise<SignedIn | null>
  verifyEmailLink(tokenHash: string, type: EmailLinkType): Promise<SignedIn | null>
  refresh(refreshToken: string): Promise<SignedIn | null>
  /** Asks Supabase Auth whether the token's session is still live (getUser), never a stored copy. */
  verify(accessToken: string): Promise<VerifiedSession | null>
  /** Ends this one session in Supabase Auth, so its tokens stop working everywhere. */
  signOut(accessToken: string): Promise<void>
  /**
   * Asks Supabase Auth to email a password-reset link. Auth sends nothing to an address without an
   * account, and answers the same; every refusal (such as asking twice in a minute) is kept quiet
   * here too, so nobody can use the answer to learn who has an account. Throws only if Auth can't
   * be reached.
   */
  requestPasswordReset(email: string): Promise<void>
  /**
   * Whether this is the password of the person whose session the token is: Auth checks it, and
   * counts the try toward its limit per visitor. The session a right answer makes is ended at once.
   */
  isPassword(accessToken: string, password: string): Promise<boolean>
  /**
   * Sets a new password for the person whose session the token is, as that person, so Auth ends
   * every other session they have and keeps this one. 'same': it already was their password.
   * 'weak': Auth's rules refused it. 'refused': the session no longer works.
   */
  setPassword(accessToken: string, password: string): Promise<PasswordResult>
}

export type PasswordResult = 'set' | 'same' | 'weak' | 'refused'

/** Supabase Auth, as the API reaches it on behalf of one visitor. */
export type AuthService = {
  /**
   * The visitor's own address goes to Auth with every call, so its limits per address (such as 30
   * sign-ins in 5 minutes) count each visitor, not all of BI's traffic from Vercel as one.
   */
  forVisitor(address: string | null): Auth
}

export type AuthOptions = {
  /** The project's address, such as https://<project>.supabase.co. */
  readonly url: string
  /**
   * The secret key (sb_secret_…). Auth trusts a visitor's address only from a request made with
   * one, and only once "IP Address Forwarding" is on in its settings. Never leaves the server.
   */
  readonly secretKey: string
  /** For tests only: a stand-in for the network. */
  readonly fetch?: typeof fetch
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** How long a call to Auth that BI makes itself may take, and the most of its answer it reads. */
const authCallLimits = { milliseconds: 10_000, answerBytes: 16 * 1024 } as const

export function createAuth(options: AuthOptions): AuthService {
  return { forVisitor: (address) => authFor(options, address) }
}

function authFor(options: AuthOptions, address: string | null): Auth {
  const headers: Record<string, string> = { apikey: options.secretKey }
  if (address !== null) headers['Sb-Forwarded-For'] = address

  // A new client for every call. It keeps nothing between calls, so one person's session can't
  // be used for someone else's request.
  const client = () =>
    new GoTrueClient({
      url: `${options.url}/auth/v1`,
      headers,
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    })

  const auth: Auth = {
    async signInWithPassword(email, password) {
      const { data, error } = await client().signInWithPassword({ email, password })
      return error ? refused(error) : signedIn(data.session)
    },

    async verifyEmailLink(tokenHash, type) {
      const { data, error } = await client().verifyOtp({ token_hash: tokenHash, type })
      return error ? refused(error) : signedIn(data.session)
    },

    async refresh(refreshToken) {
      const { data, error } = await client().refreshSession({ refresh_token: refreshToken })
      return error ? refused(error) : signedIn(data.session)
    },

    async verify(accessToken) {
      // A token that isn't even shaped like Supabase's isn't worth a call.
      const claims = claimsOf(accessToken)
      if (claims === null) return null
      const { data, error } = await client().getUser(accessToken)
      if (error) return refused(error)
      return data.user.id === claims.userId ? claims : null
    },

    async signOut(accessToken) {
      const { error } = await client().admin.signOut(accessToken, 'local')
      if (error) refused(error)
    },

    async requestPasswordReset(email) {
      const { error } = await client().resetPasswordForEmail(email)
      if (!error) return
      // A refusal (4xx) is kept quiet. Auth being down, or failing to send, is thrown, for the logs.
      const status = refusalStatus(error)
      if (status === undefined || status >= 500) throw error
    },

    async isPassword(accessToken, password) {
      const { data, error } = await client().getUser(accessToken)
      if (error) {
        refused(error)
        return false
      }
      const email = data.user.email
      if (email === undefined || email === '') return false
      const signedIn = await auth.signInWithPassword(email, password)
      if (signedIn === null) return false
      // That session was only a check: end it now, rather than leave it live for nobody.
      await auth.signOut(signedIn.tokens.accessToken)
      return true
    },

    // Supabase's client changes a password only for a session it keeps itself, and BI's client keeps
    // none, so this one call is made by hand: PUT /user as the person, to Auth's own address, with a
    // time limit, no redirects and a cap on what's read.
    async setPassword(accessToken, password) {
      const send = options.fetch ?? fetch
      const response = await send(`${options.url}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          ...headers,
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Supabase-Api-Version': '2024-01-01',
        },
        body: JSON.stringify({ password }),
        redirect: 'error',
        signal: AbortSignal.timeout(authCallLimits.milliseconds),
      })
      if (response.ok) {
        await response.body?.cancel()
        return 'set'
      }
      const code = await errorCode(response)
      if (code === 'same_password') return 'same'
      if (code === 'weak_password' || code === 'validation_failed') return 'weak'
      if (response.status === 429) throw new ApiError(429, 'Too many tries. Wait a few minutes, then try again.')
      if (response.status >= 400 && response.status < 500) return 'refused'
      throw new Error(`Supabase Auth answered ${response.status} to a password change.`)
    },
  }
  return auth
}

// The error code in one of Auth's error answers ({"code": "weak_password", ...} with the API
// version BI asks for), or null. Reads at most a few kilobytes.
async function errorCode(response: Response): Promise<string | null> {
  try {
    const text = await readCapped(response, authCallLimits.answerBytes)
    const body: unknown = JSON.parse(text)
    if (typeof body !== 'object' || body === null) return null
    const { code, error_code: errorCodeField } = body as { code?: unknown; error_code?: unknown }
    if (typeof code === 'string') return code
    return typeof errorCodeField === 'string' ? errorCodeField : null
  } catch {
    return null
  }
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new Error('Supabase Auth\'s answer was too large.')
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

// Supabase Auth said no (wrong password, a used link, a session that ended): null. Too many tries:
// 429. Anything else, such as Auth being unreachable, is thrown: the answer is a 500, and the
// cookies stay, so nobody is signed out because Auth had a bad minute. (The client reports some
// refusals, such as a session that ended, as its own error types, each with a 4xx status.)
function refused(error: unknown): null {
  const status = refusalStatus(error)
  if (status === 429) throw new ApiError(429, 'Too many tries. Wait a few minutes, then try again.')
  if (status !== undefined && status >= 400 && status < 500) return null
  throw error
}

// The status of an error Supabase Auth answered with, or nothing for anything else, including a
// fetch that failed (which the client also reports as an AuthError). The status is read rather than
// narrowed to: Vercel's own type check of the API resolves Supabase's error types differently, and
// read the narrowing as impossible.
export function refusalStatus(error: unknown): number | undefined {
  if (!isAuthError(error) || isAuthRetryableFetchError(error)) return undefined
  const { status } = error as { status?: unknown }
  return typeof status === 'number' ? status : undefined
}

function signedIn(session: Session | null): SignedIn | null {
  if (session === null) return null
  const claims = claimsOf(session.access_token)
  if (claims === null || claims.userId !== session.user.id) {
    throw new Error('Supabase Auth returned a session that doesn\'t match its own token.')
  }
  return {
    tokens: {
      accessToken: session.access_token,
      refreshToken: session.refresh_token,
      expiresIn: session.expires_in,
    },
    session: claims,
  }
}

// Reads the user and session ids from a token. Only ever used on a token that Supabase Auth has just
// issued or just checked: reading a token proves nothing about it.
function claimsOf(accessToken: string): VerifiedSession | null {
  const payload = accessToken.split('.')[1]
  if (payload === undefined) return null
  let claims: unknown
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof claims !== 'object' || claims === null) return null
  const { sub, session_id: sessionId } = claims as { sub?: unknown; session_id?: unknown }
  if (typeof sub !== 'string' || typeof sessionId !== 'string' || !uuid.test(sub) || !uuid.test(sessionId)) {
    return null
  }
  return { userId: sub, sessionId }
}

// The API's only link to Supabase Auth, and the only file that imports its client (lint enforces
// it). Supabase Auth checks every password, email link and token; this file passes on its answers.
// Tokens stay inside src/server/auth: routes get yes or no, and the cookies carry the tokens.
import { GoTrueClient, isAuthError, isAuthRetryableFetchError, type Session } from '@supabase/auth-js'
import { z } from 'zod'
import type { emailLinkTypes } from '../../shared/auth.js'
import type { VerifiedSession } from '../db/database.js'
import { ApiError } from '../errors.js'
import { qrRows } from './qr-code.js'

export type EmailLinkType = (typeof emailLinkTypes)[number]

export type Tokens = {
  readonly accessToken: string
  readonly refreshToken: string
  /** Seconds until the access token runs out. */
  readonly expiresIn: number
}

/** The person's authenticator app, as Auth answered with the session (pull request 28). */
export type TwoFactorState = {
  /** Auth's id for the authenticator app that's on, or null. BI lets each account have one. */
  readonly on: string | null
  /** Ones that were begun and never finished: they protect nothing, and are cleared before a new one. */
  readonly unfinished: readonly string[]
  /** Whether this session has given a code. */
  readonly codeGiven: boolean
}

/** A session Auth has just said is live. It may still owe a code: see owesCode. */
export type CheckedSession = { readonly session: VerifiedSession; readonly twoFactor: TwoFactorState }

export type SignedIn = CheckedSession & { readonly tokens: Tokens }

/** Whether the session gave only a password or a link, for someone with an authenticator app on. */
export const owesCode = ({ twoFactor }: CheckedSession): boolean => twoFactor.on !== null && !twoFactor.codeGiven

/** What someone needs to add BI to their authenticator app: shown to them once, and never kept or logged. */
export type AuthenticatorSetup = {
  /** The key to type, if they can't scan. */
  readonly key: string
  /** The QR code's rows, 1 for black, or null if BI couldn't read Auth's picture of it. */
  readonly qr: readonly string[] | null
}

/** Each answers null when Supabase Auth says no. If Auth can't be reached, they throw. */
export type Auth = {
  signInWithPassword(email: string, password: string): Promise<SignedIn | null>
  verifyEmailLink(tokenHash: string, type: EmailLinkType): Promise<SignedIn | null>
  refresh(refreshToken: string): Promise<SignedIn | null>
  /** Asks Supabase Auth whether the token's session is still live (getUser), never a stored copy. */
  verify(accessToken: string): Promise<CheckedSession | null>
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
  /**
   * Gives a code from the authenticator app. A right one turns the session into one that has given its
   * code, with new tokens, and turns on an app that was only begun; Auth then ends the person's other
   * sessions that haven't given one. Auth limits tries per visitor's address, never per account: count
   * one first (session.ts does).
   */
  giveCode(accessToken: string, factor: string, code: string): Promise<SignedIn | 'wrong' | 'refused'>
  /** Begins adding an authenticator app. It protects nothing until a first code is given (giveCode). */
  startAuthenticator(accessToken: string): Promise<AuthenticatorSetup | 'refused'>
  /** Takes an authenticator app off. Auth refuses it for one that's on, from a session without a code. */
  removeAuthenticator(accessToken: string, factor: string): Promise<boolean>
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

/**
 * How long a call to Auth that BI makes itself may take, and the most of its answer it reads. Only the
 * answer that begins an authenticator app is large: its QR code came to 463 KB (2026-12-26).
 */
const authCallLimits = { milliseconds: 10_000, answerBytes: 16 * 1024, setupAnswerBytes: 2 * 1024 * 1024 } as const

/** The name people see beside BI's codes in their authenticator app. */
const authenticatorName = 'Borrowed Instruction'

// What BI reads from Auth's answers to its own calls; everything else in them is ignored.
const challengeAnswer = z.object({ id: z.string().regex(uuid) })
const setupAnswer = z.object({ totp: z.object({ qr_code: z.string(), secret: z.string().regex(/^[A-Z2-7]{16,128}$/) }) })
const sessionAnswer = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  user: z.object({ id: z.string(), factors: z.unknown().optional() }),
})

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

  // Supabase's client acts as a person only for a session it keeps itself, and BI's client keeps none.
  // So the few calls made as the person (a new password, the authenticator app) are made by hand, to
  // Auth's own address, with a time limit and no redirects; their answers are read with a cap. Too many
  // tries: 429. Auth failing is thrown. Any other refusal is the caller's to read.
  const askAs = async (accessToken: string, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<Response> => {
    const send = options.fetch ?? fetch
    const response = await send(`${options.url}/auth/v1${path}`, {
      method,
      headers: {
        ...headers,
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        'X-Supabase-Api-Version': '2024-01-01',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(authCallLimits.milliseconds),
    })
    if (response.status === 429) throw new ApiError(429, 'Too many tries. Wait a few minutes, then try again.')
    if (!response.ok && (response.status < 400 || response.status >= 500)) {
      throw new Error(`Supabase Auth answered ${response.status} to ${method} ${path.split('/')[1] ?? ''}.`)
    }
    return response
  }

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
      return data.user.id === claims.userId ? checked(claims, data.user) : null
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

    async setPassword(accessToken, password) {
      const response = await askAs(accessToken, 'PUT', '/user', { password })
      if (response.ok) {
        await response.body?.cancel()
        return 'set'
      }
      const code = await errorCode(response)
      if (code === 'same_password') return 'same'
      if (code === 'weak_password' || code === 'validation_failed') return 'weak'
      return 'refused'
    },

    async giveCode(accessToken, factor, code) {
      if (!uuid.test(factor)) return 'refused'
      const asked = await askAs(accessToken, 'POST', `/factors/${factor}/challenge`, {})
      if (!asked.ok) return refusedAnswer(asked)
      const challenge = challengeAnswer.parse(await readJson(asked, authCallLimits.answerBytes))
      const answered = await askAs(accessToken, 'POST', `/factors/${factor}/verify`, { challenge_id: challenge.id, code })
      if (!answered.ok) {
        const problem = await errorCode(answered)
        return problem === 'mfa_verification_failed' || problem === 'mfa_challenge_expired' ? 'wrong' : 'refused'
      }
      const session = sessionAnswer.parse(await readJson(answered, authCallLimits.answerBytes))
      return signedInWith(session.access_token, session.refresh_token, session.expires_in, session.user)
    },

    async startAuthenticator(accessToken) {
      const response = await askAs(accessToken, 'POST', '/factors', { factor_type: 'totp', issuer: authenticatorName })
      if (!response.ok) return refusedAnswer(response)
      const { totp } = setupAnswer.parse(await readJson(response, authCallLimits.setupAnswerBytes))
      return { key: totp.secret, qr: qrRows(totp.qr_code) }
    },

    async removeAuthenticator(accessToken, factor) {
      if (!uuid.test(factor)) return false
      const response = await askAs(accessToken, 'DELETE', `/factors/${factor}`)
      await response.body?.cancel()
      return response.ok
    },
  }
  return auth
}

// The error code in one of Auth's error answers ({"code": "weak_password", ...} with the API
// version BI asks for), or null. Reads at most a few kilobytes.
async function errorCode(response: Response): Promise<string | null> {
  try {
    const body = await readJson(response, authCallLimits.answerBytes)
    if (typeof body !== 'object' || body === null) return null
    const { code, error_code: errorCodeField } = body as { code?: unknown; error_code?: unknown }
    if (typeof code === 'string') return code
    return typeof errorCodeField === 'string' ? errorCodeField : null
  } catch {
    return null
  }
}

// A refusal nobody needs to read further.
async function refusedAnswer(response: Response): Promise<'refused'> {
  await response.body?.cancel()
  return 'refused'
}

async function readJson(response: Response, maxBytes: number): Promise<unknown> {
  return JSON.parse(await readCapped(response, maxBytes)) as unknown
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
  return signedInWith(session.access_token, session.refresh_token, session.expires_in, session.user)
}

type AuthUser = { readonly id: string; readonly factors?: unknown }

function signedInWith(accessToken: string, refreshToken: string, expiresIn: number, user: AuthUser): SignedIn {
  const claims = claimsOf(accessToken)
  if (claims === null || claims.userId !== user.id) {
    throw new Error('Supabase Auth returned a session that doesn\'t match its own token.')
  }
  return { tokens: { accessToken, refreshToken, expiresIn }, ...checked(claims, user) }
}

const factorsAnswer = z.array(z.object({ id: z.string().regex(uuid), factor_type: z.string(), status: z.string() }))

// The session, with what Auth said about the person's authenticator app beside it. The database checks
// both again, from Auth's own tables (private.current_session_ok).
function checked(claims: Claims, user: AuthUser): CheckedSession {
  const factors = factorsAnswer.parse(user.factors ?? []).filter((factor) => factor.factor_type === 'totp')
  return {
    session: { userId: claims.userId, sessionId: claims.sessionId },
    twoFactor: {
      on: factors.find((factor) => factor.status === 'verified')?.id ?? null,
      unfinished: factors.filter((factor) => factor.status !== 'verified').map((factor) => factor.id),
      codeGiven: claims.codeGiven,
    },
  }
}

type Claims = VerifiedSession & { readonly codeGiven: boolean }

// Reads the user and session ids from a token, and whether its session gave a code (Auth's level
// aal2). Only ever used on a token that Supabase Auth has just issued or just checked: reading a token
// proves nothing about it.
function claimsOf(accessToken: string): Claims | null {
  const payload = accessToken.split('.')[1]
  if (payload === undefined) return null
  let claims: unknown
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof claims !== 'object' || claims === null) return null
  const { sub, session_id: sessionId, aal } = claims as { sub?: unknown; session_id?: unknown; aal?: unknown }
  if (typeof sub !== 'string' || typeof sessionId !== 'string' || !uuid.test(sub) || !uuid.test(sessionId)) {
    return null
  }
  return { userId: sub, sessionId, codeGiven: aal === 'aal2' }
}

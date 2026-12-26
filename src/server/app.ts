// The API: one Hono app, built from the route table only. This is the only file that imports Hono.
// Every request, in order:
// 1. gets a request id, and the API's security headers on its answer, whatever the answer is
// 2. a write (POST, PUT, PATCH, DELETE) must come from BI's own address, and be JSON (cross-site.ts)
// 3. the route's caller is checked. A 'curator' route runs the session step (auth/session.ts) and
//    needs a live session that owes no code; a 'moderator' or 'founder' route then asks the database
//    for the person's role; a 'schedule' route needs the scheduler's secret (schedule.ts)
// 4. the path's params and the input are checked against the route's schemas
// 5. the route answers JSON. Anything not in the table answers "not found".
// 6. an answer is private and never stored, unless its route caches (a GET anyone may call), it
//    succeeded and it sets no cookie: then Vercel's CDN keeps it, with the route's tags and any the
//    route added from its answer (at most 64; with more, it isn't kept).
import { Hono, type Context } from 'hono'
import { sessionFor, type SessionStep } from './auth/session.js'
import type { AuthService } from './auth/supabase-auth.js'
import { isJson, isOwnOrigin } from './cross-site.js'
import { roleReaches } from '../shared/account.js'
import { countCodeTry, myAccount, tooManyCodes } from './data/account.js'
import type { Database, RunnerDatabase, VerifiedSession } from './db/database.js'
import { ApiError } from './errors.js'
import { readQueueHealth } from './jobs/outbox.js'
import {
  cacheLimits,
  checkedTags,
  type QueueHealth,
  type Route,
  type ScheduleDatabase,
  type SignedInDatabase,
} from './routes/define-route.js'
import type { ProcessorClient } from './processor.js'
import { isScheduleCall } from './schedule.js'
import type { ImageCache, Storage, UploadLinks } from './storage/storage.js'
import type { Settings } from './settings.js'
import { visitorAddress } from './visitor.js'

type CacheFor = { readonly seconds: number; readonly tags: readonly string[] }

type Env = { Variables: { requestId: string; setCookies: string[]; cacheFor: CacheFor | null } }

/** What the API connects to. Null until its settings exist: routes that need one answer 503. */
export type Services = {
  readonly auth: AuthService | null
  readonly db: Database | null
  /** The outbox runner's connection and the scheduler's secret: both, or neither. */
  readonly runner?: RunnerDatabase | null
  readonly cronSecret?: string | null
  /** Deletes cached answers from Vercel's CDN, by tag. Only schedule routes get it. */
  readonly deleteCached?: (tags: readonly string[]) => Promise<void>
  /** Cloudflare R2. Only schedule routes get it; null until its settings exist, and file jobs wait. */
  readonly storage?: Storage | null
  /** Cloudflare's cache at the image address, set up with R2. Only schedule routes get it. */
  readonly imageCache?: ImageCache | null
  /** Signed links for uploads, and the picture processor. Only upload routes get them; without both, they answer 503. */
  readonly uploadLinks?: UploadLinks | null
  readonly processor?: ProcessorClient | null
  /** Keeps the function running for work after the answer is sent: Vercel's waitUntil. */
  readonly background?: (work: Promise<unknown>) => void
}

const notConnected: Services = { auth: null, db: null }

/** On every API answer. The app's own pages get theirs from vercel.json. */
export const apiHeaders: Readonly<Record<string, string>> = {
  // Never stored: by the browser, Vercel's CDN or anything in between, unless the route caches (below).
  // Every answer that sets a cookie stays private.
  'Cache-Control': 'private, no-store',
  // A JSON answer never runs as a page or loads anything.
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  // Other sites can't load an answer as an image or a script.
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

/**
 * On an answer Vercel's CDN may keep. Browsers check back every time (max-age=0), so a deleted
 * answer disappears for everyone at once. Only Vercel reads Vercel-CDN-Cache-Control.
 */
export function cacheHeaders(cache: CacheFor): Record<string, string> {
  return {
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'Vercel-CDN-Cache-Control': `max-age=${cache.seconds}`,
    'Vercel-Cache-Tag': cache.tags.join(','),
  }
}

/** Writes are small: a caption, a label, a reading. Images go straight to storage, never through the API. */
export const maxBodyBytes = 64 * 1024

export function buildApp(routes: readonly Route[], settings: Settings, services: Services = notConnected): Hono<Env> {
  const app = new Hono<Env>()

  app.use(async (c, next) => {
    const requestId = crypto.randomUUID()
    c.set('requestId', requestId)
    c.set('setCookies', [])
    c.set('cacheFor', null)
    await next()
    for (const [name, value] of Object.entries(apiHeaders)) c.res.headers.set(name, value)
    c.res.headers.set('X-Request-Id', requestId)
    const cache = c.get('cacheFor')
    if (cache !== null && c.res.status === 200 && c.get('setCookies').length === 0) {
      for (const [name, value] of Object.entries(cacheHeaders(cache))) c.res.headers.set(name, value)
    }
    // The session step's cookies go on every answer, errors included: a refresh replaces the old
    // refresh token, and losing the new one would sign the person out.
    for (const cookie of c.get('setCookies')) c.res.headers.append('Set-Cookie', cookie)
  })

  const listed = new Set<string>()
  for (const route of routes) {
    const key = `${route.method} ${route.path}`
    if (listed.has(key)) throw new Error(`The route table lists ${key} twice`)
    listed.add(key)
    app.on(route.method, route.path, (c) => answer(route, c, settings, services))
  }

  app.notFound((c) => c.json({ error: 'Not found.' }, 404))

  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message }, error.status)
    // The details stay in the logs. The answer says only that it failed, with the id to find it.
    const requestId = c.get('requestId')
    console.error(`[api] ${requestId} ${c.req.method} ${c.req.path} failed:`, error)
    return c.json({ error: 'Something went wrong.', requestId }, 500)
  })

  return app
}

async function answer(route: Route, c: Context<Env>, settings: Settings, services: Services): Promise<Response> {
  if (route.method !== 'GET') {
    if (!isOwnOrigin(c.req.raw.headers, settings.allowedOrigins)) {
      throw new ApiError(403, 'This request has to come from Borrowed Instruction itself.')
    }
    if (!isJson(c.req.header('content-type'))) {
      throw new ApiError(415, 'Send JSON.')
    }
  }

  // A schedule route opens to the scheduler's secret alone.
  let runner: RunnerDatabase | null = null
  if (route.caller === 'schedule') {
    const secret = services.cronSecret ?? null
    runner = services.runner ?? null
    if (secret === null || runner === null) throw new ApiError(503, 'The job runner isn\'t set up here.')
    if (!isScheduleCall(c.req.header('authorization'), secret)) throw new ApiError(401, 'Not allowed.')
  }

  // The session step runs only where it's needed. Every other route never reads cookies.
  let step: SessionStep | undefined
  const signedInOnly = route.caller === 'curator' || route.caller === 'moderator' || route.caller === 'founder'
  if (signedInOnly || route.signsIn) {
    if (services.auth === null) throw new ApiError(503, 'Signing in isn\'t available yet.')
    const auth = services.auth.forVisitor(visitorAddress(c.req.raw.headers))
    step = sessionFor(c.req.header('cookie'), auth, c.get('setCookies'), (session) => spendCodeTry(services.db, session))
  }
  let session: VerifiedSession | null = null
  if (signedInOnly) {
    session = (await step?.current()) ?? null
    if (session === null) throw new ApiError(401, 'Sign in first.')
    if (route.caller === 'moderator' || route.caller === 'founder') await checkRole(services.db, session, route.caller)
  }

  // The password-reset route reaches Supabase Auth without a session: it reads no cookies.
  if (route.resetsPasswords && services.auth === null) throw new ApiError(503, 'Signing in isn\'t available yet.')

  // Upload routes need both signed links and the processor.
  const uploadLinks = services.uploadLinks ?? null
  const processor = services.processor ?? null
  if (route.uploads && (uploadLinks === null || processor === null)) {
    throw new ApiError(503, 'Adding pictures isn\'t available here yet.')
  }

  const params = route.params === undefined ? undefined : check(route.params, c.req.param(), 404, 'Not found.')
  const raw = route.method === 'GET' ? c.req.query() : await readJson(c)
  const input = route.input === undefined ? undefined : check(route.input, raw, 400, 'The request is not valid.')

  let keep = route.cache !== undefined
  // Tags a cached route adds from what its answer holds, beside its own.
  const answerTags: string[] = []
  const deleteCached = services.deleteCached ?? cacheDeletionUnavailable
  const body = await route.handler({
    params,
    input,
    requestId: c.get('requestId'),
    db: runner === null ? databaseFor(services.db, session) : scheduleDatabase(runner),
    dontCache: () => {
      keep = false
    },
    cacheTags: (tags) => {
      answerTags.push(...tags)
    },
    imageHost: settings.imageHost ?? settings.images?.host ?? null,
    ...(route.signsIn && step !== undefined ? { signIn: step.controls } : {}),
    ...(route.setsPassword && step !== undefined ? { password: step.password } : {}),
    ...(route.managesTwoFactor && step !== undefined
      ? { twoFactor: step.twoFactor, password: { isCurrent: step.password.isCurrent, set: notForThisRoute } }
      : {}),
    ...(route.resetsPasswords && services.auth !== null
      ? { passwordReset: passwordResetFor(services.auth, visitorAddress(c.req.raw.headers), services.background ?? leaveRunning) }
      : {}),
    ...(route.caller === 'schedule'
      ? { deleteCached, storage: services.storage ?? null, imageCache: services.imageCache ?? null }
      : {}),
    ...(route.checksQueue ? { queueHealth: () => queueHealthFrom(services.runner ?? null, services.storage != null) } : {}),
    ...(route.uploads && uploadLinks !== null && processor !== null
      ? {
          uploads: {
            links: uploadLinks,
            processor,
            background: services.background ?? leaveRunning,
            visitorAddress: visitorAddress(c.req.raw.headers),
          },
        }
      : {}),
  })
  if (keep && route.cache !== undefined) {
    // The route's own tags must be right (a mistake fails loudly). With those from its answer, an answer
    // with more than the CDN can carry couldn't all be deleted by tag, so it isn't kept.
    const own = checkedTags(route.cache.tags({ params, input }))
    const tags = [...new Set([...own, ...answerTags])]
    if (tags.length <= cacheLimits.maxTags) c.set('cacheFor', { seconds: route.cache.seconds, tags: checkedTags(tags) })
  }
  // Not c.json: its types recurse too deeply on the Json type.
  return c.body(JSON.stringify(body), 200, { 'Content-Type': 'application/json' })
}

// Whether the signed-in person may call a moderators' or founders' route. The role, and whether it can
// be used now, come from the database, which checks the session itself. Someone without the role is
// told what anyone is told about an address that doesn't exist. The database's functions check it all
// again: this only stops a request early.
async function checkRole(db: Database | null, session: VerifiedSession, needed: 'moderator' | 'founder'): Promise<void> {
  if (db === null) throw new ApiError(503, 'The database isn\'t connected yet.')
  const account = await db.asUser(session, myAccount)
  if (account === null) throw new ApiError(401, 'Sign in first.')
  if (!roleReaches(account.role, needed)) throw new ApiError(404, 'Not found.')
  if (!account.roleReady) throw new ApiError(403, 'Give the code from your authenticator app first.')
}

// Counts one try at a code, in a transaction of its own, so it counts whatever Auth then says.
async function spendCodeTry(db: Database | null, session: VerifiedSession): Promise<void> {
  if (db === null) throw new ApiError(503, 'The database isn\'t connected yet.')
  try {
    await db.asUser(session, countCodeTry)
  } catch (error) {
    if ((error as { code?: unknown }).code === tooManyCodes) throw new ApiError(429, 'That\'s enough tries for today. Try again tomorrow.')
    throw error
  }
}

// The two-factor route may check a password, never set one.
async function notForThisRoute(): Promise<never> {
  throw new Error('This route can\'t set passwords.')
}

// The database as one request sees it. asUser runs as the caller whose session was just checked;
// a route can't name anyone else.
function databaseFor(db: Database | null, session: VerifiedSession | null): SignedInDatabase {
  const connected = () => {
    if (db === null) throw new ApiError(503, 'The database isn\'t connected yet.')
    return db
  }
  return {
    asAnonCached: (work) => connected().asAnonCached(work),
    asAnonAction: (work) => connected().asAnonAction(work),
    asUser: (work) => {
      if (session === null) throw new Error('asUser is only for routes whose caller is signed in.')
      return connected().asUser(session, work)
    },
  }
}

// The runner's connection, as a schedule route sees it: its one entry point.
function scheduleDatabase(runner: RunnerDatabase): ScheduleDatabase {
  return { asRunner: (work) => runner.asRunner(work) }
}

// Where the runner isn't set up, there's no queue to watch. The answer is kept for 30 seconds on each
// instance, so a flood of health checks can't take the runner's connections or load the database.
const healthKeptFor = 30_000
const lastHealth = new WeakMap<RunnerDatabase, { at: number; answer: Promise<QueueHealth> }>()

function queueHealthFrom(runner: RunnerDatabase | null, withStorage: boolean): Promise<QueueHealth | null> {
  if (runner === null) return Promise.resolve(null)
  const kept = lastHealth.get(runner)
  if (kept !== undefined && Date.now() - kept.at < healthKeptFor) return kept.answer
  const answer = readQueueHealth(scheduleDatabase(runner), withStorage)
  lastHealth.set(runner, { at: Date.now(), answer })
  // A failed check isn't kept: the next one asks again.
  answer.catch(() => lastHealth.delete(runner))
  return answer
}

// Asks Auth for the email after the answer, so the answer can't tell anyone whether the address has
// an account, by what it says or by how long it takes.
function passwordResetFor(auth: AuthService, address: string | null, background: (work: Promise<unknown>) => void) {
  return {
    request(email: string): void {
      background(
        auth
          .forVisitor(address)
          .requestPasswordReset(email)
          .catch((error: unknown) => {
            console.error('[auth] a password-reset email failed:', error instanceof Error ? error.message : error)
          }),
      )
    },
  }
}

// Without Vercel's waitUntil (in tests), work after the answer just runs; its failures are logged.
function leaveRunning(work: Promise<unknown>): void {
  work.catch((error: unknown) => console.error('[api] background work failed:', error))
}

async function cacheDeletionUnavailable(): Promise<void> {
  throw new Error('Deleting cached answers isn\'t available here.')
}

function check(schema: NonNullable<Route['input']>, value: unknown, status: 400 | 404, message: string): unknown {
  const result = schema.safeParse(value)
  if (!result.success) throw new ApiError(status, message)
  return result.data
}

async function readJson(c: Context<Env>): Promise<unknown> {
  const declared = Number(c.req.header('content-length') ?? 0)
  if (declared > maxBodyBytes) throw new ApiError(413, 'The request is too large.')
  const text = await c.req.text()
  if (new TextEncoder().encode(text).byteLength > maxBodyBytes) throw new ApiError(413, 'The request is too large.')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ApiError(400, 'The request is not valid JSON.')
  }
}

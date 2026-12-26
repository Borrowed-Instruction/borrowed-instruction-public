// Every API route is made with defineRoute and listed in the route table (routes/index.ts).
// The app (app.ts) is built from that table only, so every way into the server is in one list.
import type { z } from 'zod'
import type { ImageHost } from '../../shared/images.js'
import type { PasswordControls, SessionControls, TwoFactorControls } from '../auth/session.js'
import type { Database, RunnerDatabase, Work } from '../db/database.js'
import type { ProcessorClient } from '../processor.js'
import type { ImageCache, Storage, UploadLinks } from '../storage/storage.js'

export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
export type Method = (typeof methods)[number]

/**
 * Who may call a route:
 * - visitor: anyone. The route never sees who is asking.
 * - curator: someone signed in, whose session the API has just checked with Supabase Auth.
 * - schedule: the scheduler, with the runner's secret. Always a GET, since that's what it
 *   sends: the only GETs that change things. A test keeps the list.
 * - moderator: a moderator or a founder, who gave a code in the last few hours. Someone else who's
 *   signed in is answered "not found", as if the route weren't there.
 * - founder: a founder only, in the same way.
 */
export const callers = ['visitor', 'curator', 'moderator', 'founder', 'schedule'] as const
export type Caller = (typeof callers)[number]

/** What a route may answer: plain JSON, so a route can't send a Date, a Map or a whole class by mistake. */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

/** The database, as a route that anyone may call sees it: as anon only. */
export type VisitorDatabase = Pick<Database, 'asAnonCached' | 'asAnonAction'>

/** The database, as a schedule route sees it: the runner's connection only. */
export type ScheduleDatabase = Pick<RunnerDatabase, 'asRunner'>

/** What /api/health learns about the outbox: only numbers. */
export type QueueHealth = {
  readonly oldestWaitingMinutes: number
  readonly failedJobs: number
  /** How long the oldest change has waited to be copied to the record bucket; 0 without storage. */
  readonly oldestEventMinutes: number
}

/** The database, as a route for someone signed in sees it. */
export type SignedInDatabase = VisitorDatabase & {
  /** Runs as the caller, whose session the API has just checked. A route can't name anyone else. */
  asUser<T>(work: Work<T>): Promise<T>
}

/** What the password-reset route gets, and no other route. */
export type PasswordResetTools = {
  /**
   * Asks Supabase Auth to email a reset link, after the answer is sent, so the answer is the same,
   * and as quick, whether or not the address has an account. Failures go only to the logs.
   */
  request(email: string): void
}

/** What an upload route gets, and no other route: signed links, the processor, and work after the answer. */
export type UploadTools = {
  readonly links: UploadLinks
  readonly processor: ProcessorClient
  /** Keeps the function running for this work after the answer is sent (Vercel's waitUntil). */
  background(work: Promise<unknown>): void
  /** The visitor's address, read only from Vercel's x-real-ip; null anywhere else. */
  readonly visitorAddress: string | null
}

export type RouteRequest<
  Params,
  Input,
  C extends Caller = Caller,
  SignsIn extends boolean = false,
  ChecksQueue extends boolean = false,
  Uploads extends boolean = false,
  SetsPassword extends boolean = false,
  ResetsPasswords extends boolean = false,
  ManagesTwoFactor extends boolean = false,
> = {
  /** The path's parameters (such as :id), after the route's params schema checked them. */
  params: Params
  /** The query string for GET, the JSON body for other methods, after the route's input schema checked it. */
  input: Input
  requestId: string
  db: C extends 'visitor' ? VisitorDatabase : C extends 'schedule' ? ScheduleDatabase : SignedInDatabase
  /**
   * Keeps this one answer out of Vercel's CDN, on a route that caches: for an answer that's only
   * true for now, such as "no definition" because Wiktionary didn't answer. Does nothing elsewhere.
   */
  dontCache(): void
  /**
   * Adds tags to this one answer, on a route that caches, from what the answer holds: the labels a
   * search resolved, the pictures in an article. Deleting any of them then deletes this answer too.
   * Checked like the route's own tags; an answer that would carry more than 64 isn't kept. Does
   * nothing elsewhere.
   */
  cacheTags(tags: readonly string[]): void
  /** Where pictures load from here (src/shared/images.ts), or null where none is set up. Not secret. */
  imageHost: ImageHost | null
} & (SignsIn extends true ? { signIn: SessionControls } : unknown) &
  (C extends 'schedule'
    ? {
        /** Deletes every cached answer that carries one of these tags, from Vercel's CDN, at once. */
        deleteCached(tags: readonly string[]): Promise<void>
        /** Cloudflare R2, or null where it isn't set up: file jobs wait. */
        storage: Storage | null
        /** Cloudflare's cache at the image address, set up exactly where R2 is: file jobs clear it. */
        imageCache: ImageCache | null
      }
    : unknown) &
  (ChecksQueue extends true
    ? {
        /** The outbox's health, or null where the runner isn't set up. */
        queueHealth(): Promise<QueueHealth | null>
      }
    : unknown) &
  (Uploads extends true ? { uploads: UploadTools } : unknown) &
  (SetsPassword extends true ? { password: PasswordControls } : unknown) &
  (ResetsPasswords extends true ? { passwordReset: PasswordResetTools } : unknown) &
  (ManagesTwoFactor extends true ? { twoFactor: TwoFactorControls; password: Pick<PasswordControls, 'isCurrent'> } : unknown)

/**
 * Vercel's CDN keeps the route's answers and serves them to everyone, so only a GET that anyone may
 * call can cache: it never reads cookies, and its answer is the same for everyone. Only answers
 * that succeed are kept.
 */
export type CacheRule<Params, Input> = {
  /** How long the CDN keeps an answer. Deleting by tag ends it sooner. */
  seconds: number
  /**
   * Labels on the answer, so the CDN can delete every answer with one of them at once, such as all
   * answers that show an image once it's hidden. Letters, digits and :%_.-, at most 200 characters.
   */
  tags: (request: { params: Params; input: Input }) => string[]
}

/** The longest a cached answer may live, and the most tags it may carry (Vercel allows 128). */
export const cacheLimits = { maxSeconds: 7 * 24 * 60 * 60, maxTags: 64 } as const

const cacheTag = /^[A-Za-z0-9:%_.-]{1,200}$/

/** Throws unless every tag is one the CDN accepts. */
export function checkedTags(tags: readonly string[]): string[] {
  const distinct = [...new Set(tags)]
  if (distinct.length === 0 || distinct.length > cacheLimits.maxTags || !distinct.every((tag) => cacheTag.test(tag))) {
    throw new Error('A cached answer needs 1 to 64 tags, each letters, digits and :%_.- only.')
  }
  return distinct
}

type Output<Schema> = Schema extends z.ZodType ? z.output<Schema> : undefined

type RouteSpec<
  ParamsSchema,
  InputSchema,
  C extends Caller,
  SignsIn extends boolean,
  ChecksQueue extends boolean,
  Uploads extends boolean,
  SetsPassword extends boolean,
  ResetsPasswords extends boolean,
  ManagesTwoFactor extends boolean,
> = {
  method: Method
  /** Lowercase words joined by hyphens, and :params, such as /api/images/:id/labels. */
  path: `/api/${string}`
  caller: C
  /**
   * Only for the routes that sign people in and out: a POST that anyone may call. The route gets
   * signIn, and nothing else may set the session cookies. A test keeps the list.
   */
  signsIn?: SignsIn
  /** Only for /api/health: a GET anyone may call, never cached, that reads the outbox's health. A test keeps the list. */
  checksQueue?: ChecksQueue
  /**
   * Only for the upload routes: a write by someone signed in. The route gets signed links to R2 and
   * the processor (uploads). A test keeps the list.
   */
  uploads?: Uploads
  /**
   * Only for PATCH /api/me: a write by someone signed in. The route may check the person's password
   * and set a new one (password), through Supabase Auth. A test keeps the list.
   */
  setsPassword?: SetsPassword
  /**
   * Only for POST /api/auth/reset: a POST anyone may call. The route may ask Supabase Auth to email a
   * reset link (passwordReset), and never reads cookies. A test keeps the list.
   */
  resetsPasswords?: ResetsPasswords
  /**
   * Only for /api/me/two-factor: a write by someone signed in. The route may add the person's
   * authenticator app or take it off (twoFactor), and check their password. A test keeps the list.
   */
  managesTwoFactor?: ManagesTwoFactor
  /** Required if the path has :params; a path that fails it answers "not found". */
  params?: ParamsSchema
  /** Without it, the query string (GET) or the body (other methods) is ignored. */
  input?: InputSchema
  /** Only for a GET that anyone may call. A test checks each such answer is the same for everyone. */
  cache?: CacheRule<Output<ParamsSchema>, Output<InputSchema>>
  handler: (
    request: RouteRequest<
      Output<ParamsSchema>,
      Output<InputSchema>,
      C,
      SignsIn,
      ChecksQueue,
      Uploads,
      SetsPassword,
      ResetsPasswords,
      ManagesTwoFactor
    >,
  ) => Json | Promise<Json>
}

declare const routeBrand: unique symbol

/** A route made with defineRoute. Only defineRoute makes one, and the app accepts nothing else. */
export type Route = {
  readonly method: Method
  readonly path: string
  readonly caller: Caller
  readonly signsIn: boolean
  readonly checksQueue: boolean
  readonly uploads: boolean
  readonly setsPassword: boolean
  readonly resetsPasswords: boolean
  readonly managesTwoFactor: boolean
  readonly cache: CacheRule<unknown, unknown> | undefined
  readonly params: z.ZodType | undefined
  readonly input: z.ZodType | undefined
  readonly handler: (
    request: RouteRequest<unknown, unknown, Caller, false> & {
      signIn?: SessionControls
      deleteCached?: (tags: readonly string[]) => Promise<void>
      storage?: Storage | null
      imageCache?: ImageCache | null
      queueHealth?: () => Promise<QueueHealth | null>
      uploads?: UploadTools
      password?: PasswordControls
      passwordReset?: PasswordResetTools
      twoFactor?: TwoFactorControls
    },
  ) => Json | Promise<Json>
  readonly [routeBrand]: true
}

const routePath = /^\/api(\/([a-z0-9]+(-[a-z0-9]+)*|:[a-z][a-zA-Z0-9]*))+$/

export function defineRoute<
  ParamsSchema extends z.ZodType | undefined = undefined,
  InputSchema extends z.ZodType | undefined = undefined,
  C extends Caller = Caller,
  SignsIn extends boolean = false,
  ChecksQueue extends boolean = false,
  Uploads extends boolean = false,
  SetsPassword extends boolean = false,
  ResetsPasswords extends boolean = false,
  ManagesTwoFactor extends boolean = false,
>(
  spec: RouteSpec<ParamsSchema, InputSchema, C, SignsIn, ChecksQueue, Uploads, SetsPassword, ResetsPasswords, ManagesTwoFactor>,
): Route {
  // The types already require these; the checks also stop a route built around the types.
  if (!methods.includes(spec.method)) {
    throw new Error(`${String(spec.path)}: unknown method ${String(spec.method)}`)
  }
  if (!callers.includes(spec.caller)) {
    throw new Error(`${spec.method} ${String(spec.path)}: every route must declare who may call it`)
  }
  if (typeof spec.path !== 'string' || !routePath.test(spec.path)) {
    throw new Error(`${spec.method} ${String(spec.path)}: a path is /api/ then lowercase words or :params`)
  }
  if (spec.path.includes('/:') && spec.params === undefined) {
    throw new Error(`${spec.method} ${spec.path}: a path with :params needs a params schema`)
  }
  if (typeof spec.handler !== 'function') {
    throw new Error(`${spec.method} ${spec.path}: a route needs a handler`)
  }
  const signsIn = spec.signsIn === true
  if (spec.signsIn !== undefined && typeof spec.signsIn !== 'boolean') {
    throw new Error(`${spec.method} ${spec.path}: signsIn is true or left out`)
  }
  if (signsIn && (spec.method !== 'POST' || spec.caller !== 'visitor')) {
    throw new Error(`${spec.method} ${spec.path}: a route that signs people in or out is a POST anyone may call`)
  }
  if (spec.caller === 'schedule' && (spec.method !== 'GET' || spec.cache !== undefined || signsIn)) {
    throw new Error(`${spec.method} ${spec.path}: a schedule route is a GET, never cached`)
  }
  const checksQueue = spec.checksQueue === true
  if (spec.checksQueue !== undefined && typeof spec.checksQueue !== 'boolean') {
    throw new Error(`${spec.method} ${spec.path}: checksQueue is true or left out`)
  }
  if (checksQueue && (spec.method !== 'GET' || spec.caller !== 'visitor' || spec.cache !== undefined || signsIn)) {
    throw new Error(`${spec.method} ${spec.path}: only a GET anyone may call, never cached, may check the queue`)
  }
  const uploads = spec.uploads === true
  if (spec.uploads !== undefined && typeof spec.uploads !== 'boolean') {
    throw new Error(`${spec.method} ${spec.path}: uploads is true or left out`)
  }
  if (uploads && (spec.method === 'GET' || spec.caller !== 'curator' || spec.cache !== undefined || signsIn || checksQueue)) {
    throw new Error(`${spec.method} ${spec.path}: only a write by someone signed in may use uploads`)
  }
  const setsPassword = spec.setsPassword === true
  if (spec.setsPassword !== undefined && typeof spec.setsPassword !== 'boolean') {
    throw new Error(`${spec.method} ${spec.path}: setsPassword is true or left out`)
  }
  if (setsPassword && (spec.method === 'GET' || spec.caller !== 'curator' || spec.cache !== undefined || signsIn || checksQueue || uploads)) {
    throw new Error(`${spec.method} ${spec.path}: only a write by someone signed in may set passwords`)
  }
  const resetsPasswords = spec.resetsPasswords === true
  if (spec.resetsPasswords !== undefined && typeof spec.resetsPasswords !== 'boolean') {
    throw new Error(`${spec.method} ${spec.path}: resetsPasswords is true or left out`)
  }
  if (
    resetsPasswords &&
    (spec.method !== 'POST' || spec.caller !== 'visitor' || spec.cache !== undefined || signsIn || checksQueue || uploads || setsPassword)
  ) {
    throw new Error(`${spec.method} ${spec.path}: only a POST anyone may call may send reset links`)
  }
  const managesTwoFactor = spec.managesTwoFactor === true
  if (spec.managesTwoFactor !== undefined && typeof spec.managesTwoFactor !== 'boolean') {
    throw new Error(`${spec.method} ${spec.path}: managesTwoFactor is true or left out`)
  }
  if (
    managesTwoFactor &&
    (spec.method === 'GET' || spec.caller !== 'curator' || spec.cache !== undefined || signsIn || checksQueue || uploads || setsPassword || resetsPasswords)
  ) {
    throw new Error(`${spec.method} ${spec.path}: only a write by someone signed in may manage two-factor sign-in`)
  }
  if (spec.cache !== undefined) {
    if (spec.method !== 'GET' || spec.caller !== 'visitor' || signsIn) {
      throw new Error(`${spec.method} ${spec.path}: only a GET that anyone may call can be cached`)
    }
    const { seconds } = spec.cache
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > cacheLimits.maxSeconds) {
      throw new Error(`${spec.method} ${spec.path}: a cache lasts 1 second to 7 days`)
    }
    if (typeof spec.cache.tags !== 'function') {
      throw new Error(`${spec.method} ${spec.path}: a cache needs its tags`)
    }
  }
  return Object.freeze({
    method: spec.method,
    path: spec.path,
    caller: spec.caller,
    signsIn,
    checksQueue,
    uploads,
    setsPassword,
    resetsPasswords,
    managesTwoFactor,
    cache: spec.cache,
    params: spec.params,
    input: spec.input,
    handler: spec.handler,
  }) as unknown as Route
}

// The settings the API reads, checked once when it starts. If one is wrong, the API refuses to start
// instead of half-working. Every setting the API reads is declared here.
import { z } from 'zod'
import { isImageHost, productionImageHost, type ImageHost } from '../shared/images.js'
import type { Bucket } from './storage/storage.js'

// A host name as Vercel gives it: lowercase, no scheme, no port, no path.
const hostName = z
  .string()
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/)

// This machine, where the local Supabase runs over plain http.
const localHosts = new Set(['127.0.0.1', 'localhost'])

const supabaseUrl = z.string().refine((value) => {
  try {
    const url = new URL(value)
    const secure = url.protocol === 'https:' || (url.protocol === 'http:' && localHosts.has(url.hostname))
    return secure && url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === ''
  } catch {
    return false
  }
})

// A database address that logs in as the given role, which can do nothing by itself: never as
// postgres or any other role. Through Supabase's pooler the user name is <role>.<project>.
const loginUrl = (role: 'bi_app' | 'bi_jobs') =>
  z.string().refine((value) => {
    try {
      const url = new URL(value)
      const user = decodeURIComponent(url.username)
      // No settings after a ?: the database wrapper decides the encryption, and pg would let an
      // sslmode there override it.
      const plain = url.search === '' && url.hash === ''
      return (url.protocol === 'postgresql:' || url.protocol === 'postgres:') && plain && (user === role || user.startsWith(`${role}.`))
    } catch {
      return false
    }
  })

// The API connects as bi_app.
const databaseUrl = loginUrl('bi_app')

// The processor's address: https, a host name and nothing else.
const processorUrl = z.string().refine((value) => {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.port === '' &&
      (url.pathname === '/' || url.pathname === '') &&
      url.search === '' &&
      url.hash === '' &&
      `https://${url.hostname}` === value.replace(/\/$/, '')
    )
  } catch {
    return false
  }
})

// An R2 bucket's name: lowercase letters, digits and hyphens.
const bucketName = z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/)

const schema = z.object({
  // Set by Vercel on every deployment (its "system environment variables").
  VERCEL_ENV: z.enum(['production', 'preview', 'development']).optional(),
  VERCEL_URL: hostName.optional(),
  VERCEL_BRANCH_URL: hostName.optional(),
  VERCEL_PROJECT_PRODUCTION_URL: hostName.optional(),
  // The link to Supabase: all three, or none. Without them the API serves only what needs neither
  // sign-in nor the database, and the rest answers 503.
  SUPABASE_URL: supabaseUrl.optional(),
  // The secret key (sb_secret_…): marked sensitive in Vercel. Supabase Auth trusts the visitor's
  // address only from a request made with one.
  SUPABASE_SECRET_KEY: z.string().regex(/^sb_secret_[A-Za-z0-9_-]{16,200}$/).optional(),
  // bi_app's address, with its password: set by hand in Vercel, marked sensitive.
  DATABASE_URL: databaseUrl.optional(),
  // The outbox runner: both, or neither. bi_jobs' address, with its password, and the secret the
  // scheduler sends with every call to the runner. Both marked sensitive in Vercel.
  JOBS_DATABASE_URL: loginUrl('bi_jobs').optional(),
  CRON_SECRET: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/).optional(),
  // Cloudflare R2, where pictures' files live: all seven, or none. The account's id, a token
  // limited to these four buckets (its two keys, marked sensitive in Vercel), and the buckets' names.
  R2_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  R2_ACCESS_KEY_ID: z.string().regex(/^[A-Za-z0-9]{16,128}$/).optional(),
  R2_SECRET_ACCESS_KEY: z.string().regex(/^[A-Za-z0-9]{32,256}$/).optional(),
  R2_BUCKET_ORIGINALS: bucketName.optional(),
  R2_BUCKET_WEB: bucketName.optional(),
  R2_BUCKET_EVIDENCE: bucketName.optional(),
  R2_BUCKET_RECORD: bucketName.optional(),
  // The picture processor (processor/, its own Vercel project): both, or neither. Its address, such as
  // https://bi-processor.vercel.app, and the secret it takes from this environment (STAGING_SECRET or
  // PRODUCTION_SECRET there), marked sensitive. Without them, or without R2, uploads answer 503.
  PROCESSOR_URL: processorUrl.optional(),
  PROCESSOR_SECRET: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  // The image address, where visitors' browsers load the web sizes from: all three, or none, and only
  // with R2's seven. The host, one of BI's image hosts (src/shared/images.ts); its Cloudflare zone's
  // id; and a token limited to clearing that zone's cache, marked sensitive in Vercel.
  IMAGE_HOST: z.string().refine(isImageHost).optional(),
  CLOUDFLARE_ZONE_ID: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  // Cloudflare's tokens: 40 letters and digits, or, since 2026, a prefix such as cfat_ before them
  // and a checksum after.
  CLOUDFLARE_PURGE_TOKEN: z.string().regex(/^[A-Za-z0-9_-]{40,200}$/).optional(),
})

/** The name of every setting the API reads. The build check makes sure none reaches the browser files. */
export const serverSettingNames: readonly string[] = Object.keys(schema.shape)

const supabaseSettingNames = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'DATABASE_URL'] as const
const runnerSettingNames = ['JOBS_DATABASE_URL', 'CRON_SECRET'] as const
const processorSettingNames = ['PROCESSOR_URL', 'PROCESSOR_SECRET'] as const
const imageSettingNames = ['IMAGE_HOST', 'CLOUDFLARE_ZONE_ID', 'CLOUDFLARE_PURGE_TOKEN'] as const
const storageSettingNames = [
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET_ORIGINALS',
  'R2_BUCKET_WEB',
  'R2_BUCKET_EVIDENCE',
  'R2_BUCKET_RECORD',
] as const

/**
 * Staging's Supabase project, bi-staging (its ref, as in https://<ref>.supabase.co; not a secret).
 * Previews must use it and production must not (pull request 23), so a whole set of one
 * environment's database settings pasted into the other's stops the API. If staging is ever made
 * again, this changes with it.
 */
export const stagingSupabaseProject = 'tphpncmvidiwdilequhh'

/** Vite's development server on this machine. */
const localOrigin = 'http://localhost:5173'

export type SupabaseSettings = {
  readonly url: string
  readonly secretKey: string
  readonly databaseUrl: string
}

export type RunnerSettings = {
  /** bi_jobs' address. */
  readonly databaseUrl: string
  /** What the scheduler sends, as `Authorization: Bearer <secret>`. */
  readonly cronSecret: string
}

export type StorageSettings = {
  readonly accountId: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  /** Each bucket's name in this environment. */
  readonly buckets: Readonly<Record<Bucket, string>>
}

export type ProcessorSettings = {
  /** Such as https://bi-processor.vercel.app, with no slash at the end. */
  readonly url: string
  /** Sent as `Authorization: Bearer <secret>`. */
  readonly secret: string
}

export type ImageSettings = {
  /** Such as img-staging.borrowedinstruction.com: where the web sizes are served from. */
  readonly host: ImageHost
  /** The Cloudflare zone the host is in, whose cache the runner clears. */
  readonly zoneId: string
  /** A token that can only clear that zone's cache. Sent as `Authorization: Bearer <token>`. */
  readonly purgeToken: string
}

export type Settings = {
  /** BI's own addresses, such as https://borrowed-instruction.vercel.app: the only origins a write may come from. */
  allowedOrigins: ReadonlySet<string>
  /** Null until Supabase is connected to this deployment. */
  supabase?: SupabaseSettings | null
  /** Null until the outbox runner is set up on this deployment. */
  runner?: RunnerSettings | null
  /** Null until Cloudflare R2 is set up on this deployment. */
  storage?: StorageSettings | null
  /** The image address: set exactly when storage is. */
  images?: ImageSettings | null
  /**
   * Where pictures load from, for the read routes' answers: the image address's host. On this machine
   * it may be set alone (IMAGE_HOST only), so the screens show staging's pictures. Null where none is set.
   */
  imageHost?: ImageHost | null
  /** Null until the picture processor is set up for this deployment. */
  processor?: ProcessorSettings | null
}

export function loadSettings(env: Readonly<Record<string, string | undefined>>): Settings {
  // Vercel can set a setting to an empty string; treat that as not set.
  const present = Object.fromEntries(
    Object.entries(env).filter(([name, value]) => serverSettingNames.includes(name) && value !== undefined && value !== ''),
  )
  const parsed = schema.safeParse(present)
  if (!parsed.success) {
    // Name the settings, never their values.
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))]
    throw new Error(`The API can't start. These settings are wrong: ${names.join(', ')}`)
  }
  const settings = parsed.data
  const deployed = settings.VERCEL_ENV === 'production' || settings.VERCEL_ENV === 'preview'
  const supabase = supabaseSettings(settings, deployed)
  const runner = runnerSettings(settings)
  const storage = storageSettings(settings)
  // On this machine, IMAGE_HOST may be set alone: the screens then show the pictures at that address
  // (staging's placeholder files have the local seed's keys). Nothing here clears its cache or touches
  // R2. A deployment needs all three with R2's seven, or none.
  const hostAlone =
    !deployed &&
    storage === null &&
    settings.IMAGE_HOST !== undefined &&
    settings.CLOUDFLARE_ZONE_ID === undefined &&
    settings.CLOUDFLARE_PURGE_TOKEN === undefined
  const images = hostAlone ? null : imageSettings(settings)
  const aloneHost = hostAlone ? settings.IMAGE_HOST : undefined
  const imageHost = images?.host ?? (aloneHost !== undefined && isImageHost(aloneHost) ? aloneHost : null)
  const processor = processorSettings(settings)
  // The web bucket's files are public at the image address, and a takedown isn't finished until
  // Cloudflare's copies are cleared too. So R2 never runs here without the means to clear them.
  if ((storage === null) !== (images === null)) {
    const missing = storage === null ? storageSettingNames : imageSettingNames
    throw new Error(`The API can't start. R2 and the image address go together, and these are missing: ${missing.join(', ')}`)
  }
  const production = settings.VERCEL_ENV === 'production'
  keepToEnvironment(settings, production, imageHost)
  if (deployed) oneSupabaseProject(settings, production)
  if (production) {
    // Production has all of it or none (as before the alpha): never a part that answers 503 unnoticed.
    const groups = [
      [supabaseSettingNames, supabase],
      [runnerSettingNames, runner],
      [storageSettingNames, storage],
      [imageSettingNames, images],
      [processorSettingNames, processor],
    ] as const
    const missing = groups.filter(([, group]) => group === null).flatMap(([names]) => names)
    if (missing.length > 0 && missing.length < groups.flatMap(([names]) => names).length) {
      throw new Error(`The API can't start. Production needs every setting or none, and these are missing: ${missing.join(', ')}`)
    }
  }

  if (deployed) {
    if (settings.VERCEL_URL === undefined) {
      throw new Error("The API can't start. VERCEL_URL is missing")
    }
    const hosts = [settings.VERCEL_URL]
    if (settings.VERCEL_BRANCH_URL !== undefined) hosts.push(settings.VERCEL_BRANCH_URL)
    // Previews also get VERCEL_PROJECT_PRODUCTION_URL, but a preview takes writes only from itself.
    if (settings.VERCEL_ENV === 'production') {
      if (settings.VERCEL_PROJECT_PRODUCTION_URL === undefined) {
        throw new Error("The API can't start. VERCEL_PROJECT_PRODUCTION_URL is missing")
      }
      hosts.push(settings.VERCEL_PROJECT_PRODUCTION_URL)
    }
    return { allowedOrigins: new Set(hosts.map((host) => `https://${host}`)), supabase, runner, storage, images, imageHost, processor }
  }

  // On this machine, and in tests.
  return { allowedOrigins: new Set([localOrigin]), supabase, runner, storage, images, imageHost, processor }
}

/**
 * Each environment keeps to its own picture address and buckets: production's are used only on
 * production, and staging's everywhere else (previews and this machine). So a setting pasted into the
 * wrong environment in Vercel stops the API, rather than mixing staging's files with production's.
 */
function keepToEnvironment(settings: z.output<typeof schema>, production: boolean, imageHost: ImageHost | null): void {
  if (imageHost !== null && (imageHost === productionImageHost) !== production) {
    throw new Error(`The API can't start. This setting belongs to ${production ? 'staging' : 'production'}: IMAGE_HOST`)
  }
  // Each bucket by its exact name, so none can stand in for another: evidence in the originals
  // bucket would lose its lock.
  const prefix = production ? 'bi-production-' : 'bi-staging-'
  const buckets = [
    ['R2_BUCKET_ORIGINALS', 'originals'],
    ['R2_BUCKET_WEB', 'web'],
    ['R2_BUCKET_EVIDENCE', 'evidence'],
    ['R2_BUCKET_RECORD', 'record'],
  ] as const
  const wrong = buckets.filter(([name, role]) => settings[name] !== undefined && settings[name] !== `${prefix}${role}`).map(([name]) => name)
  if (wrong.length > 0) {
    throw new Error(`The API can't start. These buckets aren't ${production ? 'production' : 'staging'}'s (${prefix}…): ${wrong.join(', ')}`)
  }
}

/**
 * On a deployment, the API's address for Supabase and both database logins name one project
 * (<project>.supabase.co, and bi_app.<project> and bi_jobs.<project> at the pooler), so staging's
 * database can never sit behind production's sign-in, or the reverse; and that project is staging's
 * on a preview, and not staging's on production.
 */
function oneSupabaseProject(settings: z.output<typeof schema>, production: boolean): void {
  const projects = new Map<string, string>()
  if (settings.SUPABASE_URL !== undefined) {
    projects.set('SUPABASE_URL', /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec(settings.SUPABASE_URL)?.[1] ?? '')
  }
  for (const [name, role] of [
    ['DATABASE_URL', 'bi_app'],
    ['JOBS_DATABASE_URL', 'bi_jobs'],
  ] as const) {
    const value = settings[name]
    if (value === undefined) continue
    const user = decodeURIComponent(new URL(value).username)
    projects.set(name, user.startsWith(`${role}.`) ? user.slice(role.length + 1) : '')
  }
  const named = new Set(projects.values())
  if (named.has('') || named.size > 1) {
    throw new Error(`The API can't start. These settings must name one Supabase project: ${[...projects.keys()].join(', ')}`)
  }
  const [project] = named
  if (project !== undefined && (project === stagingSupabaseProject) === production) {
    const whose = production ? "name staging's Supabase project" : "don't name staging's Supabase project"
    throw new Error(`The API can't start. These settings ${whose}: ${[...projects.keys()].join(', ')}`)
  }
}

function runnerSettings(settings: z.output<typeof schema>): RunnerSettings | null {
  const missing = runnerSettingNames.filter((name) => settings[name] === undefined)
  if (missing.length === runnerSettingNames.length) return null
  if (missing.length > 0) {
    throw new Error(`The API can't start. These settings go together, and these are missing: ${missing.join(', ')}`)
  }
  const { JOBS_DATABASE_URL: databaseUrl, CRON_SECRET: cronSecret } = settings
  if (databaseUrl === undefined || cronSecret === undefined) return null
  return { databaseUrl, cronSecret }
}

function processorSettings(settings: z.output<typeof schema>): ProcessorSettings | null {
  const missing = processorSettingNames.filter((name) => settings[name] === undefined)
  if (missing.length === processorSettingNames.length) return null
  if (missing.length > 0) {
    throw new Error(`The API can't start. These settings go together, and these are missing: ${missing.join(', ')}`)
  }
  const { PROCESSOR_URL: url, PROCESSOR_SECRET: secret } = settings
  if (url === undefined || secret === undefined) return null
  return { url: url.replace(/\/$/, ''), secret }
}

function imageSettings(settings: z.output<typeof schema>): ImageSettings | null {
  const missing = imageSettingNames.filter((name) => settings[name] === undefined)
  if (missing.length === imageSettingNames.length) return null
  if (missing.length > 0) {
    throw new Error(`The API can't start. These settings go together, and these are missing: ${missing.join(', ')}`)
  }
  const { IMAGE_HOST: host, CLOUDFLARE_ZONE_ID: zoneId, CLOUDFLARE_PURGE_TOKEN: purgeToken } = settings
  if (host === undefined || zoneId === undefined || purgeToken === undefined || !isImageHost(host)) return null
  return { host, zoneId, purgeToken }
}

function storageSettings(settings: z.output<typeof schema>): StorageSettings | null {
  const missing = storageSettingNames.filter((name) => settings[name] === undefined)
  if (missing.length === storageSettingNames.length) return null
  if (missing.length > 0) {
    throw new Error(`The API can't start. These settings go together, and these are missing: ${missing.join(', ')}`)
  }
  const {
    R2_ACCOUNT_ID: accountId,
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
    R2_BUCKET_ORIGINALS: originals,
    R2_BUCKET_WEB: web,
    R2_BUCKET_EVIDENCE: evidence,
    R2_BUCKET_RECORD: record,
  } = settings
  if (accountId === undefined || accessKeyId === undefined || secretAccessKey === undefined) return null
  if (originals === undefined || web === undefined || evidence === undefined || record === undefined) return null
  // Four different buckets: the public one must never double as a private one.
  if (new Set([originals, web, evidence, record]).size !== 4) {
    throw new Error("The API can't start. The four R2 buckets must be different: R2_BUCKET_ORIGINALS, R2_BUCKET_WEB, R2_BUCKET_EVIDENCE, R2_BUCKET_RECORD")
  }
  return { accountId, accessKeyId, secretAccessKey, buckets: { originals, web, evidence, record } }
}

function supabaseSettings(settings: z.output<typeof schema>, deployed: boolean): SupabaseSettings | null {
  const missing = supabaseSettingNames.filter((name) => settings[name] === undefined)
  if (missing.length === supabaseSettingNames.length) return null
  if (missing.length > 0) {
    throw new Error(`The API can't start. These settings go together, and these are missing: ${missing.join(', ')}`)
  }
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: secretKey, DATABASE_URL: databaseUrl } = settings
  if (url === undefined || secretKey === undefined || databaseUrl === undefined) return null
  // A deployment talks to Supabase over HTTPS only.
  if (deployed && !url.startsWith('https://')) {
    throw new Error("The API can't start. These settings are wrong: SUPABASE_URL")
  }
  return { url: url.replace(/\/$/, ''), secretKey, databaseUrl }
}

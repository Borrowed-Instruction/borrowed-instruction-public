// The processor's settings, read once as it starts. It holds no database, Auth or R2 credentials:
// only the shared secrets its callers send, and the id of BI's Cloudflare account, whose R2 address
// is the only place it reads from or writes to.
import { createHash, timingSafeEqual } from 'node:crypto'

export type Settings = {
  /** The SHA-256 of each secret a caller may send. Compared in constant time. */
  readonly secretDigests: readonly Buffer[]
  /** BI's Cloudflare account id: links must point at {accountId}.r2.cloudflarestorage.com. */
  readonly accountId: string
}

type Env = Readonly<Record<string, string | undefined>>

// openssl rand -hex 32 makes 64 lowercase hex digits.
const secretShape = /^[0-9a-f]{64}$/
const accountShape = /^[0-9a-f]{32}$/

/**
 * Two secrets, one for each environment that calls the processor: staging's previews, and from the
 * alpha, production. Either works; one is enough. Until there's a secret and the account id, the
 * processor answers 503. A setting that's there but malformed stops it starting, so a typo shows at
 * once rather than as refusals.
 */
export function loadSettings(env: Env): Settings | null {
  const secrets: string[] = []
  for (const name of ['STAGING_SECRET', 'PRODUCTION_SECRET'] as const) {
    const value = env[name]
    if (value === undefined || value === '') continue
    if (!secretShape.test(value)) throw new Error(`${name} must be 64 lowercase hex digits (openssl rand -hex 32).`)
    secrets.push(value)
  }
  const accountId = env['R2_ACCOUNT_ID']
  if (accountId !== undefined && accountId !== '' && !accountShape.test(accountId)) {
    throw new Error('R2_ACCOUNT_ID must be the 32 hex digits of BI\'s Cloudflare account id.')
  }
  if (secrets.length === 0 || accountId === undefined || accountId === '') return null
  if (new Set(secrets).size !== secrets.length) throw new Error('STAGING_SECRET and PRODUCTION_SECRET must differ.')
  return { secretDigests: secrets.map(digest), accountId }
}

const digest = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest()

/**
 * Whether an Authorization header carries one of the secrets. Every secret is compared, in constant
 * time, whatever the first comparison found.
 */
export function callerAllowed(header: string | null, settings: Settings): boolean {
  if (header === null || header.length > 300 || !header.startsWith('Bearer ')) return false
  const presented = digest(header.slice('Bearer '.length))
  let allowed = false
  for (const known of settings.secretDigests) {
    if (timingSafeEqual(presented, known)) allowed = true
  }
  return allowed
}

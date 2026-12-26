// Shared set-up for the database tests. They run against the local Supabase that
// `supabase start` runs, on this machine or the CI runner, never against staging or production.
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'
import { inject } from 'vitest'
import type { AuthService } from '../../src/server/auth/supabase-auth.js'

// The local database's address, from `supabase status` (global-setup.ts).
const ownerUrl = () => inject('localSupabase').dbUrl

// Connects as postgres, the owner, to set up and inspect. The code under test never does.
export async function connectAsOwner(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: ownerUrl() })
  try {
    await client.connect()
  } catch (error) {
    throw new Error('Can\'t reach the local database. Start it first: supabase start', { cause: error })
  }
  return client
}

// The login roles have no passwords in the migrations. Each test run gives one a random password,
// and takes it away again at the end.
export async function openLogin(owner: pg.Client, role: 'bi_app' | 'bi_jobs'): Promise<string> {
  const password = randomBytes(24).toString('base64url')
  await owner.query(`alter role ${role} password ${owner.escapeLiteral(password)}`)
  const url = new URL(ownerUrl())
  url.username = role
  url.password = password
  return url.toString()
}

export async function closeLogin(owner: pg.Client, role: 'bi_app' | 'bi_jobs'): Promise<void> {
  await owner.query(`alter role ${role} password null`)
}

export const openBiAppLogin = (owner: pg.Client) => openLogin(owner, 'bi_app')
export const closeBiAppLogin = (owner: pg.Client) => closeLogin(owner, 'bi_app')

export async function connectAsBiApp(connectionString: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString })
  await client.connect()
  return client
}

export type TestPerson = { readonly userId: string; readonly sessionId: string }

type PersonOptions = {
  readonly banned?: boolean
  readonly deleted?: boolean
  readonly sessionRanOut?: boolean
}

// Adds a person and one session straight into Supabase Auth's tables, as Auth itself would.
export async function addPerson(owner: pg.Client, options: PersonOptions = {}): Promise<TestPerson> {
  const userId = randomUUID()
  const sessionId = randomUUID()
  await owner.query(
    `insert into auth.users (id, aud, role, email, created_at, updated_at, banned_until, deleted_at)
     values ($1, 'authenticated', 'authenticated', $2, now(), now(),
             case when $3 then now() + interval '1 day' end,
             case when $4 then now() end)`,
    [userId, `${userId}@example.test`, options.banned ?? false, options.deleted ?? false],
  )
  await owner.query(
    `insert into auth.sessions (id, user_id, created_at, updated_at, not_after)
     values ($1, $2, now(), now(), case when $3 then now() - interval '1 minute' end)`,
    [sessionId, userId, options.sessionRanOut ?? false],
  )
  return { userId, sessionId }
}

type CodeOptions = {
  /** How long ago the code was given, as Postgres writes it. */
  readonly ago?: string
  /** How long ago the authenticator app was added. */
  readonly appAdded?: string
}

/** Gives someone an authenticator app, and nothing else: their session still owes its code. Answers the app's id. */
export async function addAuthenticator(owner: pg.Client, person: TestPerson, added = '1 day'): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
     values (gen_random_uuid(), $1, gen_random_uuid()::text, 'totp', 'verified', now() - $2::interval, now()) returning id`,
    [person.userId, added],
  )
  return rows[0]!.id
}

/** Gives someone an authenticator app, and their session a code from it, as Supabase Auth records both. */
export async function giveCode(owner: pg.Client, person: TestPerson, { ago = '0 minutes', appAdded = '1 day' }: CodeOptions = {}): Promise<void> {
  const factor = await addAuthenticator(owner, person, appAdded)
  await owner.query(`update auth.sessions set aal = 'aal2', factor_id = $2 where id = $1`, [person.sessionId, factor])
  await owner.query(
    `insert into auth.mfa_amr_claims (id, session_id, authentication_method, created_at, updated_at)
     values (gen_random_uuid(), $1, 'totp', now() - $2::interval, now() - $2::interval)`,
    [person.sessionId, ago],
  )
}

/** Sets a role straight in the table, given just now. ops.set_role has its own tests (roles.test.ts). */
export async function setRole(owner: pg.Client, person: TestPerson, role: 'curator' | 'moderator' | 'founder'): Promise<void> {
  await owner.query(`update public.users set role = $2, role_since = case when $2 <> 'curator' then now() end where id = $1`, [person.userId, role])
}

/** Supabase Auth, standing in for the API's token check: it knows these tokens, and nothing else. */
export function authKnowing(tokens: ReadonlyMap<string, TestPerson>): AuthService {
  return {
    forVisitor: () => ({
      signInWithPassword: async () => null,
      verifyEmailLink: async () => null,
      refresh: async () => null,
      verify: async (token) => {
        const person = tokens.get(token)
        if (person === undefined) return null
        return {
          session: { userId: person.userId, sessionId: person.sessionId },
          twoFactor: { on: null, unfinished: [], codeGiven: false },
        }
      },
      signOut: async () => undefined,
      requestPasswordReset: async () => undefined,
      isPassword: async () => false,
      setPassword: async () => 'refused',
      giveCode: async () => 'refused',
      startAuthenticator: async () => 'refused',
      removeAuthenticator: async () => false,
    }),
  }
}

/** The code an authenticator app shows now for a key (RFC 6238: SHA-1, 30 seconds, six digits). */
export function codeFor(key: string, at = Date.now()): string {
  const bits = [...key].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('')
  const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)))
  const digest = createHmac('sha1', secret).update(counter).digest()
  const number = (digest.readUInt32BE(digest[19]! & 15) & 0x7fffffff) % 1_000_000
  return String(number).padStart(6, '0')
}

export async function removePeople(owner: pg.Client, people: readonly TestPerson[]): Promise<void> {
  const ids = people.map((person) => person.userId)
  // What they did, wherever it was: a library draw can land on a seeded picture.
  await owner.query('delete from public.rate_limits where user_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.reports where reporter_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.label_removal_requests where requested_by = any($1::uuid[])', [ids])
  await owner.query('delete from public.activity_reads where user_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.image_edits where edited_by = any($1::uuid[])', [ids])
  await owner.query('delete from public.reading_mode_draws where user_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.pair_events where written_by = any($1::uuid[])', [ids])
  await owner.query('delete from public.saves where user_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.reading_likes where user_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.readings where author_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.image_labels where added_by = any($1::uuid[])', [ids])
  await owner.query('delete from auth.sessions where user_id = any($1::uuid[])', [ids])
  await owner.query('delete from auth.users where id = any($1::uuid[])', [ids])
  // BI's own rows outlive the Auth accounts on purpose; remove the test ones.
  await owner.query('delete from public.retired_handles where user_id = any($1::uuid[])', [ids])
  await owner.query('delete from public.users where id = any($1::uuid[])', [ids])
}

export type PictureOptions = {
  readonly status?: 'processing' | 'live' | 'hidden' | 'restricted' | 'removed' | 'quarantined'
  readonly legalHold?: boolean
  readonly phash?: string
  readonly pdq?: string
}

// A picture with one file, made by the owner, as the upload steps will later.
export async function addPicture(owner: pg.Client, uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const { rows } = await owner.query<{ id: string }>('insert into public.images (uploaded_by) values ($1) returning id', [
    uploader.userId,
  ])
  const id = rows[0]!.id
  const file = await owner.query<{ id: string }>(
    `insert into public.image_files (image_id, key, content_type, width, height, bytes, phash, pdq, web_version)
     values ($1, $2, 'image/jpeg', 800, 600, 1000, $3::bit(64), $4::bit(256), 1) returning id`,
    [id, randomBytes(16).toString('hex'), options.phash ?? null, options.pdq ?? null],
  )
  const status = options.status ?? 'live'
  if (status !== 'processing') {
    await owner.query('update public.images set file_id = $2, ratio = 0.75, status = $3, legal_hold = $4 where id = $1', [
      id,
      file.rows[0]!.id,
      status,
      options.legalHold ?? false,
    ])
  }
  return id
}

// Removes test pictures with everything on them. A held or quarantined picture is let go first.
export async function removePictures(owner: pg.Client, ids: readonly string[]): Promise<void> {
  await owner.query('begin')
  try {
    await owner.query(`update public.images set legal_hold = false, status = 'hidden' where id = any($1::bigint[])`, [ids])
    await owner.query('delete from public.image_files where image_id = any($1::bigint[])', [ids])
    await owner.query('delete from public.images where id = any($1::bigint[])', [ids])
    await owner.query('commit')
  } catch (error) {
    await owner.query('rollback')
    throw error
  }
}

// A label of four words or more, as one saved before labels were limited to three (pull request 26)
// still is: added with the trigger off, inside one transaction, so no other session sees it off.
export async function addOldLongLabel(owner: pg.Client, text: string): Promise<string> {
  await owner.query('begin')
  try {
    await owner.query('alter table public.labels disable trigger bi_refuse_long_label')
    const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [text])
    await owner.query('alter table public.labels enable trigger bi_refuse_long_label')
    await owner.query('commit')
    return rows[0]!.id
  } catch (error) {
    await owner.query('rollback')
    throw error
  }
}

// Postgres's code for "permission denied".
export const permissionDenied = '42501'

// Runs a query that must fail, and returns Postgres's error code.
export async function errorCodeOf(attempt: Promise<unknown>): Promise<string | undefined> {
  try {
    await attempt
  } catch (error) {
    return (error as { code?: string }).code
  }
  throw new Error('The query was expected to fail, and it succeeded.')
}

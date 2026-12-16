// The one way the API reaches the database. Why it works this way: "How the server reaches the
// database" in the security doc.
//
// The API logs in as bi_app, which can do nothing by itself. Every query runs inside one of three
// entry points. Each is one transaction, switched to the right role for that transaction only:
//   asAnonCached  public reads whose answer may be cached for everyone. Read-only, as anon. It
//                 takes no request, so it can't see cookies or who is asking.
//   asAnonAction  signed-out actions, such as signing in or the report form, as anon.
//   asUser        signed-in requests, as authenticated, with the person's verified ids as claims.
// Row-level security and the grants on the allowlist (tests/db/allowlist.ts) decide the rest.
//
// The outbox runner has a connection of its own (createRunnerDatabase): it logs in as bi_jobs, which
// can do nothing by itself either, and its one entry point, asRunner, switches to outbox_runner,
// which may only call the runner's few functions.
import { AsyncLocalStorage } from 'node:async_hooks'
import { attachDatabasePool } from '@vercel/functions'
import pg from 'pg'
import { isSql, type Sql } from './sql.js'
import { supabaseRootCertificate } from './supabase-root-certificate.js'

export { sql, type Sql, type SqlValue } from './sql.js'

export type Row = Record<string, unknown>

export type Transaction = {
  // Runs one query made with the sql tag, and returns its rows. Name every column; never ask for
  // whole rows.
  query<R extends Row = Row>(query: Sql): Promise<R[]>
}

// A signed-in person, as Supabase Auth confirmed them: only the session step makes these, from
// getUser()'s answer, never from the cookie alone. The database checks again: policies call
// private.current_session_ok(), which looks the session up in auth.sessions.
export type VerifiedSession = {
  readonly userId: string
  readonly sessionId: string
}

export type Work<T> = (tx: Transaction) => Promise<T>

export type Database = {
  asAnonCached<T>(work: Work<T>): Promise<T>
  asAnonAction<T>(work: Work<T>): Promise<T>
  asUser<T>(session: VerifiedSession, work: Work<T>): Promise<T>
  close(): Promise<void>
}

/** The outbox runner's connection: one entry point, as outbox_runner. */
export type RunnerDatabase = {
  asRunner<T>(work: Work<T>): Promise<T>
  close(): Promise<void>
}

export type DatabaseOptions = {
  // bi_app's connection address: Supabase's pooler, in transaction mode.
  readonly connectionString: string
  // Connections per function instance. The pooler keeps a separate pool for each login role.
  readonly maxConnections?: number
}

// Limits for every transaction. The login role's own limits stop applying after a role switch,
// so they're set again each time.
const limits = {
  statementTimeout: '5s',
  lockTimeout: '2s',
  idleInTransactionTimeout: '10s',
} as const

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Identity = {
  readonly role: 'anon' | 'authenticated' | 'outbox_runner'
  readonly claims: string
  readonly readOnly: boolean
}

const anonClaims = JSON.stringify({ role: 'anon' })

// Set while a transaction's work runs, so a second entry point can't open beside it.
const transactionOpen = new AsyncLocalStorage<true>()

/** The local Supabase, on this machine or the CI runner: no encryption. (A URL keeps IPv6's brackets.) */
const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * How to reach the database. Anywhere but this machine, the connection is encrypted and the server
 * must prove it's Supabase's, with a certificate signed by Supabase's root and naming the host.
 * The address can't change that: one with settings after a ? (or a #) is refused, because pg
 * would let an sslmode there override this.
 */
export function connectionFor(connectionString: string): pg.PoolConfig {
  const url = new URL(connectionString)
  if (url.search !== '' || url.hash !== '') {
    throw new Error('The database address must not carry settings after a ? or a #.')
  }
  if (localHosts.has(url.hostname)) return { connectionString, ssl: false }
  return { connectionString, ssl: { ca: supabaseRootCertificate, rejectUnauthorized: true } }
}

function poolFor(options: DatabaseOptions, applicationName: string): pg.Pool {
  const pool = new pg.Pool({
    ...connectionFor(options.connectionString),
    max: options.maxConnections ?? 5,
    idleTimeoutMillis: 5_000,
    connectionTimeoutMillis: 5_000,
    allowExitOnIdle: true,
    application_name: applicationName,
  })

  // The pool drops a connection that fails while idle. Without a listener, the error would stop
  // the whole process.
  pool.on('error', (error) => {
    console.error('A pooled database connection failed while idle:', error.message)
  })

  // On Vercel, a function can be paused while its connections sit idle, leaving them open on the
  // pooler. This keeps it running just long enough for the idle timeout to close them. Anywhere
  // else, including tests, it does nothing.
  attachDatabasePool(pool)
  return pool
}

/** Runs one transaction's work on the pool, switched to the identity's role for that transaction only. */
function transactionsOn(pool: pg.Pool) {
  return async function run<T>(identity: Identity, work: Work<T>): Promise<T> {
    if (transactionOpen.getStore()) {
      throw new Error('A database transaction is already open here. Pass its transaction on instead.')
    }

    const client = await pool.connect()
    let open = true
    let unusable: Error | undefined

    const transaction: Transaction = {
      async query<R extends Row = Row>(query: Sql): Promise<R[]> {
        if (!open) throw new Error('This transaction has ended. Run queries inside its callback.')
        if (!isSql(query)) throw new TypeError('Write queries with the sql tag.')
        const result = await client.query<R>({ text: query.text, values: [...query.values] })
        return result.rows
      },
    }

    try {
      await client.query(identity.readOnly ? 'begin read only' : 'begin')
      // set_config(..., true) is SET LOCAL: everything here ends with the transaction. The claims
      // replace any earlier ones, and the older single claim, which auth.uid() reads first, is
      // blanked. The role switch comes last.
      await client.query(
        `select
           pg_catalog.set_config('request.jwt.claims', $1, true),
           pg_catalog.set_config('request.jwt.claim.sub', '', true),
           pg_catalog.set_config('statement_timeout', $2, true),
           pg_catalog.set_config('lock_timeout', $3, true),
           pg_catalog.set_config('idle_in_transaction_session_timeout', $4, true),
           pg_catalog.set_config('role', $5, true)`,
        [
          identity.claims,
          limits.statementTimeout,
          limits.lockTimeout,
          limits.idleInTransactionTimeout,
          identity.role,
        ],
      )
      const result = await transactionOpen.run(true, () => work(transaction))
      await client.query('commit')
      return result
    } catch (error) {
      try {
        await client.query('rollback')
      } catch (rollbackError) {
        unusable = rollbackError instanceof Error ? rollbackError : new Error('The rollback failed.')
      }
      throw error
    } finally {
      open = false
      // A connection that couldn't roll back is closed instead of going back to the pool.
      client.release(unusable)
    }
  }
}

export function createDatabase(options: DatabaseOptions): Database {
  const pool = poolFor(options, 'bi-api')
  const run = transactionsOn(pool)

  return {
    asAnonCached: (work) => run({ role: 'anon', claims: anonClaims, readOnly: true }, work),

    asAnonAction: (work) => run({ role: 'anon', claims: anonClaims, readOnly: false }, work),

    async asUser(session, work) {
      if (!uuid.test(session.userId) || !uuid.test(session.sessionId)) {
        throw new TypeError('asUser needs a verified session: a user id and a session id.')
      }
      const claims = JSON.stringify({
        sub: session.userId,
        session_id: session.sessionId,
        role: 'authenticated',
      })
      return run({ role: 'authenticated', claims, readOnly: false }, work)
    },

    close: () => pool.end(),
  }
}

/**
 * The outbox runner's connection, separate from the website's: bi_jobs' address. Its one entry point
 * switches to outbox_runner for one transaction, with no claims, so auth.uid() is empty.
 */
export function createRunnerDatabase(options: DatabaseOptions): RunnerDatabase {
  const pool = poolFor(options, 'bi-runner')
  const run = transactionsOn(pool)
  return {
    asRunner: (work) => run({ role: 'outbox_runner', claims: '{}', readOnly: false }, work),
    close: () => pool.end(),
  }
}

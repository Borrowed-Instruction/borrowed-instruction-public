// npm run dev:local: the development server with BI's API on the local Supabase, and nothing to set
// up by hand. It reads the local Supabase's addresses from `supabase status`, gives bi_app a fresh
// random password there (the database tests do the same, and take it away when they finish), and
// starts Vite with those settings in this process only: nothing is written to a file. Pictures load
// from staging's image address, since the local seed's file keys are staging's.
//
// Only ever the local Supabase: it refuses any database that isn't on this machine.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { createServer } from 'vite'

const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])

type Status = { DB_URL?: string; API_URL?: string; SECRET_KEY?: string }

function localStatus(): Required<Status> {
  let status: Status
  try {
    status = JSON.parse(execFileSync('supabase', ['status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })) as Status
  } catch {
    throw new Error('The local Supabase isn\'t running. Start it first: supabase start')
  }
  const { DB_URL, API_URL, SECRET_KEY } = status
  if (DB_URL === undefined || API_URL === undefined || SECRET_KEY === undefined) throw new Error('`supabase status` didn\'t list the local addresses.')
  if (!localHosts.has(new URL(DB_URL).hostname) || !localHosts.has(new URL(API_URL).hostname)) {
    throw new Error('That Supabase isn\'t on this machine. dev:local only ever uses the local one.')
  }
  return { DB_URL, API_URL, SECRET_KEY }
}

async function openBiAppLogin(ownerUrl: string): Promise<string> {
  const owner = new pg.Client({ connectionString: ownerUrl })
  await owner.connect()
  try {
    const password = randomBytes(24).toString('base64url')
    await owner.query(`alter role bi_app password ${owner.escapeLiteral(password)}`)
    const url = new URL(ownerUrl)
    url.username = 'bi_app'
    url.password = password
    return url.toString()
  } finally {
    await owner.end()
  }
}

const status = localStatus()
process.env.SUPABASE_URL = status.API_URL
process.env.SUPABASE_SECRET_KEY = status.SECRET_KEY
process.env.DATABASE_URL = await openBiAppLogin(status.DB_URL)
process.env.IMAGE_HOST ??= 'img-staging.borrowedinstruction.com'

const server = await createServer()
await server.listen()
server.printUrls()

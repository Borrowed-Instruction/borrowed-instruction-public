// Reads the local Supabase's addresses and keys from `supabase status`, once, before the database
// tests run. They're the Supabase CLI's local defaults, and they stay in memory: nothing here writes
// them anywhere. In CI, SUPABASE_CLI says where the CLI is.
import { execFileSync } from 'node:child_process'
import type { TestProject } from 'vitest/node'

export type LocalSupabase = {
  readonly apiUrl: string
  readonly dbUrl: string
  readonly mailpitUrl: string
  readonly publishableKey: string
  readonly secretKey: string
}

declare module 'vitest' {
  export interface ProvidedContext {
    localSupabase: LocalSupabase
  }
}

export default function setup(project: TestProject): void {
  let output: string
  try {
    output = execFileSync(process.env.SUPABASE_CLI ?? 'supabase', ['status', '--output', 'json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch (error) {
    throw new Error('Can\'t reach the local Supabase. Start it first: supabase start', { cause: error })
  }
  const status = JSON.parse(output) as Record<string, string | undefined>
  const need = (name: string): string => {
    const value = status[name]
    if (value === undefined || value === '') throw new Error(`supabase status doesn't give ${name}`)
    return value
  }
  project.provide('localSupabase', {
    apiUrl: need('API_URL'),
    dbUrl: need('DB_URL'),
    mailpitUrl: need('MAILPIT_URL'),
    publishableKey: need('PUBLISHABLE_KEY'),
    secretKey: need('SECRET_KEY'),
  })
}

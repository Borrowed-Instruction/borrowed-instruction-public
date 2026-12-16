// Rules the linter can't enforce on its own.
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))

function filesIn(folder: string): string[] {
  return readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|js|mjs)$/.test(entry.name))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
}

const sourceFiles = ['src', 'api', 'tests', 'scripts'].flatMap(filesIn)
const serverFiles = ['src/server', 'api'].flatMap(filesIn)
const wrapper = 'src/server/db/database.ts'

function migrations(): string[] {
  const folder = 'supabase/migrations'
  return readdirSync(join(root, folder))
    .filter((name) => name.endsWith('.sql'))
    .map((name) => `${folder}/${name}`)
}

describe('the code', () => {
  it('never switches lint rules off with a comment', () => {
    // oxlint has no flag to ignore these comments, so the security rules would be easy to skip.
    // (Built from parts so this file doesn't match itself.)
    const disabling = new RegExp(['oxlint', 'eslint'].map((tool) => `${tool}-disable`).join('|'))
    const offenders = sourceFiles.filter((file) => disabling.test(readFileSync(join(root, file), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('reads no settings in browser code except through the browser-safe list', () => {
    // Browser code may read import.meta.env (Vite's settings, limited by vite.config.ts), never process.env.
    const offenders = filesIn('src/web').filter((file) => readFileSync(join(root, file), 'utf8').includes('process.env'))
    expect(offenders).toEqual([])
  })

  it('names its columns: no select * or returning *, in server code or migrations', () => {
    // Routes answer named fields, never whole rows, and a view made with select * freezes its
    // columns when it's created.
    const wholeRows = /\b(select|returning)\s+(distinct\s+)?(\w+\.)?\*/i
    const offenders = [...serverFiles, ...migrations()].filter((file) =>
      wholeRows.test(readFileSync(join(root, file), 'utf8')),
    )
    expect(offenders).toEqual([])
  })

  it('switches database roles and claims only in the wrapper', () => {
    // Anywhere else, a query could act as someone it isn't.
    const switching =
      /\bset\s+(local\s+|session\s+)?(role|session\s+authorization)\b|\breset\s+(role|all|session\s+authorization)\b|set_config\s*\(|request\.jwt/i
    const offenders = serverFiles
      .filter((file) => file !== wrapper)
      .filter((file) => switching.test(readFileSync(join(root, file), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('never trusts a session it hasn\'t checked with Supabase Auth', () => {
    // Supabase's getSession reads a stored session without asking Auth whether it's still live.
    // (Built from parts so this file doesn't match itself.)
    const storedSession = new RegExp(`\\b${'get'}Session\\s*\\(`)
    const offenders = [...serverFiles, ...filesIn('src/web')].filter((file) =>
      storedSession.test(readFileSync(join(root, file), 'utf8')),
    )
    expect(offenders).toEqual([])
  })

  it('makes the session cookies only in the cookie module, and sends them only from app.ts', () => {
    const mentioning = (pattern: RegExp) =>
      serverFiles.filter((file) => pattern.test(readFileSync(join(root, file), 'utf8')))
    expect(mentioning(/__Host-bi-/)).toEqual(['src/server/auth/cookies.ts'])
    expect(mentioning(/Set-Cookie/i)).toEqual(['src/server/app.ts'])
  })

  it('names migrations by the time they were made, so they run in order', () => {
    // Make them with: supabase migration new <name>. (CI separately refuses changes to a migration
    // that's already on main.)
    const names = migrations().map((file) => file.split('/').pop() ?? '')
    expect(names.every((name) => /^\d{14}_[a-z0-9_]+\.sql$/.test(name))).toBe(true)
    expect(names).toEqual([...names].sort())
  })
})

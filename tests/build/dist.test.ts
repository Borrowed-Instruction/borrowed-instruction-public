// Checks the built browser files in dist/, after npm run build. Everything in dist/ is public:
// anyone can download and read it.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { serverSettingNames } from '../../src/server/settings.js'

const dist = fileURLToPath(new URL('../../dist', import.meta.url))

function builtFiles(): Array<{ file: string; text: string }> {
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error('dist/index.html is missing: run npm run build first')
  }
  return readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(html|js|mjs|css|json|svg|txt|map)$/.test(entry.name))
    .map((entry) => {
      const path = join(entry.parentPath, entry.name)
      return { file: relative(dist, path), text: readFileSync(path, 'utf8') }
    })
}

describe('the built browser files', () => {
  const files = builtFiles()

  it('exist', () => {
    expect(files.some((f) => f.file === 'index.html')).toBe(true)
    expect(files.some((f) => f.file.endsWith('.js'))).toBe(true)
  })

  // The browser talks only to BI's API, so no key of any kind belongs here, not even a publishable one.
  const keyPatterns: Array<[string, RegExp]> = [
    ['a Supabase secret key', /sb_secret_/],
    ['a Supabase publishable key', /sb_publishable_/],
    ['a signed token, such as an old Supabase key', /eyJhbGciOi[A-Za-z0-9_-]{10,}/],
    ["Supabase's service role", /service_role/],
    ['a database address', /postgres(ql)?:\/\//],
    ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ]

  it.each(keyPatterns)('hold no %s', (_name, pattern) => {
    expect(files.filter((f) => pattern.test(f.text)).map((f) => f.file)).toEqual([])
  })

  it("hold none of the API's setting names, so no server code is built into them", () => {
    // Minifying renames functions but keeps strings, so the names of the settings the server reads
    // would show if server code were built into the browser files.
    const found = files.flatMap((f) => serverSettingNames.filter((name) => f.text.includes(name)).map((name) => `${f.file}: ${name}`))
    expect(found).toEqual([])
  })

  it('give the page no inline scripts or on… attributes, which the Content Security Policy would block', () => {
    const page = readFileSync(join(dist, 'index.html'), 'utf8')
    const scripts = page.match(/<script\b[^>]*>/gi) ?? []
    expect(scripts.length).toBeGreaterThan(0)
    expect(scripts.filter((tag) => !/\ssrc=/i.test(tag))).toEqual([])
    expect(page.match(/<[^>]+\son[a-z]+\s*=/gi) ?? []).toEqual([])
  })
})

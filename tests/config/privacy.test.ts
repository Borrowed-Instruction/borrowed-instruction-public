// The privacy notice on Home (placeholder text until Justin's, Sahor, 2026-12-14): it's a page
// beside Guidelines & Governance with a footer link, it says it's a placeholder, and what it says
// about cookies and the browser stays true to the code.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { clearedCookies, sessionCookies } from '../../src/server/auth/cookies.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(join(root, path), 'utf8')
// The notice's own text, read as source: it's browser code, which these tests can't import.
const notice = read('src/web/screens/home/privacy.ts')

/** Every file under a folder, as a path from the repo's root. */
function files(folder: string): string[] {
  return readdirSync(join(root, folder)).flatMap((name) => {
    const path = join(folder, name)
    return statSync(join(root, path)).isDirectory() ? files(path) : [path]
  })
}

describe('the privacy notice', () => {
  it('is a page on Home right after Guidelines & Governance, with a link in the footer', () => {
    const home = read('src/web/screens/home/Home.tsx')
    expect(home).toContain("const PAGES = ['About', 'Guidelines & Governance', 'Privacy', ")
    expect(home).toContain("{ label: 'Privacy', onClick: () => goTo('Privacy') }")
  })

  it('says it is a placeholder, first', () => {
    expect(notice).toMatch(/lead: \[\n\s+'This is a short placeholder/)
  })

  it("names BI's own addresses for deleting an account and for takedowns", () => {
    expect(notice).toContain('${contactAddresses.hello}')
    expect(notice).toContain('${contactAddresses.takedowns}')
    expect(notice).not.toMatch(/[a-z0-9.-]+@[a-z0-9-]+\.[a-z]|example\.com/)
  })

  it('says BI sets two cookies, and the API makes exactly two', () => {
    expect(notice).toContain('BI sets two cookies')
    // Every cookie the API sends comes from these two (tests/config/repo-rules.test.ts keeps
    // Set-Cookie to app.ts, which sends only what cookies.ts makes).
    const tokens = { accessToken: 'a'.repeat(32), refreshToken: 'b'.repeat(32), expiresIn: 3600 }
    const names = [...sessionCookies(tokens), ...clearedCookies()].map((cookie) => cookie.slice(0, cookie.indexOf('=')))
    expect(new Set(names)).toEqual(new Set(['__Host-bi-access', '__Host-bi-refresh']))
  })

  it('says BI stores nothing else in the browser, and no browser code does', () => {
    expect(notice).toContain('stores nothing else in your browser')
    const code = files('src/web').filter((path) => /\.(ts|tsx)$/.test(path))
    expect(code.length).toBeGreaterThan(50)
    const storing = code.filter((path) => /localStorage|sessionStorage|indexedDB|document\.cookie|cookieStore|navigator\.storage|caches\.open/.test(read(path)))
    expect(storing).toEqual([])
  })
})

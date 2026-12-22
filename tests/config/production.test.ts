// What production shows the world from the alpha (pull request 23): BI's own contact addresses, a
// security.txt that names one of them, and nothing for search engines while invite-only.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { contactAddresses, instagramUrl } from '../../src/web/contact.js'

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('contact addresses', () => {
  it('are all on BI\'s own domain', () => {
    for (const address of Object.values(contactAddresses)) expect(address).toMatch(/^[a-z]+@borrowedinstruction\.com$/)
  })

  it('replace the prototype\'s placeholders in Home\'s footer', () => {
    const home = read('src/web/screens/home/Home.tsx')
    expect(home).not.toMatch(/example\.com/i)
    expect(home).toContain('`mailto:${contactAddresses.hello}`')
    expect(home).toContain('`mailto:${contactAddresses.takedowns}`')
  })

  it('link to BI\'s Instagram account in Home\'s footer (Sahor, 2026-12-21)', () => {
    expect(instagramUrl).toBe('https://www.instagram.com/borrowedinstruction/')
    expect(read('src/web/screens/home/Home.tsx')).toContain('href: instagramUrl')
  })
})

describe('security.txt', () => {
  const fields = new Map(
    read('public/.well-known/security.txt')
      .trim()
      .split('\n')
      .map((line) => {
        const at = line.indexOf(': ')
        return [line.slice(0, at), line.slice(at + 2)] as const
      }),
  )

  it('names BI\'s security address and its own canonical address', () => {
    expect(fields.get('Contact')).toBe(`mailto:${contactAddresses.security}`)
    expect(fields.get('Canonical')).toBe('https://borrowedinstruction.com/.well-known/security.txt')
  })

  it('runs out within a year, as RFC 9116 asks, and is renewed before it does', () => {
    const expires = Date.parse(fields.get('Expires') ?? '')
    expect(expires).toBeGreaterThan(Date.now())
    expect(expires - Date.now()).toBeLessThan(366 * 24 * 60 * 60 * 1000)
  })
})

describe('robots.txt', () => {
  it('keeps every crawler out while the alpha is invite-only', () => {
    const lines = read('public/robots.txt')
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('#'))
    expect(lines).toEqual(['User-agent: *', 'Disallow: /'])
  })
})

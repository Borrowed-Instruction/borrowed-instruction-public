// vercel.json holds the app's security headers and sends /api/... to the API. These tests make any
// change to them visible in review: loosening the policy means changing this file too.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { imageHosts } from '../../src/shared/images.js'
import { uploadHosts } from '../../src/shared/uploads.js'

type Header = { key: string; value: string }
type VercelConfig = {
  regions: string[]
  functions: Record<string, { maxDuration: number }>
  rewrites: Array<{ source: string; destination: string }>
  headers: Array<{ source: string; headers: Header[] }>
}

const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')) as VercelConfig

describe('vercel.json', () => {
  it('has no cron: Vercel Hobby refuses one more often than daily, so the runner is called from outside', () => {
    expect(config).not.toHaveProperty('crons')
  })

  it('runs the API in London, next to the database', () => {
    expect(config.regions).toEqual(['lhr1'])
  })

  it('gives the API 90 seconds, so an upload\'s files made after the answer can still be saved', () => {
    // inspect (30 s at most) and make (58 s at most) must fit (src/server/processor.ts).
    expect(config.functions).toEqual({ 'api/index.ts': { maxDuration: 90 } })
  })

  it('sends every /api/ address to the API, and every other address to the app', () => {
    expect(config.rewrites).toEqual([
      { source: '/api/(.*)', destination: '/api' },
      { source: '/((?!api/).*)', destination: '/index.html' },
    ])
  })

  it("gives the app's pages exactly these security headers, and every answer noindex while invite-only; the API sets its own", () => {
    expect(config.headers).toEqual([
      {
        source: '/((?!api/).*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: https://img-staging.borrowedinstruction.com https://img.borrowedinstruction.com; font-src 'self'; connect-src 'self' https://c6aeb7308918155802c8ea1d0d5769c6.r2.cloudflarestorage.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
          },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
      // Kept out of search engines while the alpha is invite-only (Sahor, 2026-12-12), with
      // public/robots.txt. Both come off at public launch.
      { source: '/(.*)', headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] },
    ])
  })

  it('lets images load only from BI itself, upload previews (blob:) and BI\'s own image hosts', () => {
    // src/shared/images.ts builds every image address, from these hosts only, and IMAGE_HOST must be
    // one of them: so the app never builds an address the page would refuse to load.
    const policy = config.headers[0]?.headers.find((header) => header.key === 'Content-Security-Policy')?.value ?? ''
    const imgSrc = policy.split('; ').find((directive) => directive.startsWith('img-src '))
    expect(imgSrc).toBe(`img-src 'self' blob: ${imageHosts.map((host) => `https://${host}`).join(' ')}`)
  })

  it('lets the page call only BI itself, and R2\'s address for an upload\'s file', () => {
    // src/web/api.ts sends a file only to uploadHosts (the one exception, Sahor, 2026-12-06): the page
    // allows those hosts and no others, so a link to anywhere else couldn't be called either.
    const policy = config.headers[0]?.headers.find((header) => header.key === 'Content-Security-Policy')?.value ?? ''
    const connectSrc = policy.split('; ').find((directive) => directive.startsWith('connect-src '))
    expect(connectSrc).toBe(`connect-src 'self' ${uploadHosts.map((host) => `https://${host}`).join(' ')}`)
  })
})

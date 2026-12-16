// What Vercel's CDN may keep: only answers from routes that cache, a GET anyone may call, which
// succeeded and set no cookie. And the cached-responses test: every cached route answers the same
// to someone signed in as to a visitor, and never sets a cookie.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { buildApp } from '../../src/server/app.js'
import { accessCookie, refreshCookie } from '../../src/server/auth/cookies.js'
import type { Auth, AuthService } from '../../src/server/auth/supabase-auth.js'
import { ApiError } from '../../src/server/errors.js'
import { defineRoute } from '../../src/server/routes/define-route.js'
import { termTag } from '../../src/server/routes/define.js'
import { routes } from '../../src/server/routes/index.js'
import { testSettings } from './helpers.js'
import { readRouteExamples } from './read-route-examples.js'

// A stand-in for Supabase Auth that fails the test if anything asks it: a cached route must
// never look at who is asking.
const untouchable: AuthService = {
  forVisitor: () =>
    new Proxy({} as Auth, {
      get: () => {
        throw new Error('A cached route asked who is signed in.')
      },
    }),
}

const signedInCookies = `${accessCookie}=access-1; ${refreshCookie}=refresh-1`

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a route that caches', () => {
  const kept = defineRoute({
    method: 'GET',
    path: '/api/test/kept',
    caller: 'visitor',
    input: z.object({ id: z.string().regex(/^\d+$/) }),
    cache: { seconds: 600, tags: ({ input }) => ['things', `thing:${input.id}`] },
    handler: ({ input, dontCache }) => {
      if (input.id === '0') dontCache()
      if (input.id === '9') throw new ApiError(409, 'Already there.')
      return { id: input.id }
    },
  })
  const app = buildApp([kept], testSettings, { auth: untouchable, db: null })

  it('lets Vercel\'s CDN keep a good answer, with its tags, and makes browsers check back', async () => {
    const response = await app.request('/api/test/kept?id=7')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
    expect(response.headers.get('vercel-cdn-cache-control')).toBe('max-age=600')
    expect(response.headers.get('vercel-cache-tag')).toBe('things,thing:7')
  })

  it('keeps nothing when the route says this answer is only for now', async () => {
    const response = await app.request('/api/test/kept?id=0')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.has('vercel-cdn-cache-control')).toBe(false)
  })

  it.each([
    ['an error the route gives', '/api/test/kept?id=9', 409],
    ['an input that fails its schema', '/api/test/kept?id=abc', 400],
  ])('keeps nothing for %s', async (_case, path, status) => {
    const response = await app.request(path)
    expect(response.status).toBe(status)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.has('vercel-cache-tag')).toBe(false)
  })

  it('keeps the API\'s other security headers', async () => {
    const response = await app.request('/api/test/kept?id=7')
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })
})

describe('a route that doesn\'t cache', () => {
  it('is never kept', async () => {
    const plain = defineRoute({ method: 'GET', path: '/api/test/plain', caller: 'visitor', handler: () => ({ ok: true }) })
    const response = await buildApp([plain], testSettings).request('/api/test/plain')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.has('vercel-cdn-cache-control')).toBe(false)
  })
})

describe('defineRoute', () => {
  const handler = () => null
  const cache = { seconds: 60, tags: () => ['x'] }

  it.each([
    ['a POST', { method: 'POST' as const, caller: 'visitor' as const }],
    ['a route for someone signed in', { method: 'GET' as const, caller: 'curator' as const }],
  ])('refuses to cache %s', (_case, spec) => {
    expect(() => defineRoute({ ...spec, path: '/api/x', cache, handler })).toThrow('only a GET that anyone may call')
  })

  it.each([0, 1.5, 8 * 24 * 60 * 60])('refuses a cache of %s seconds', (seconds) => {
    expect(() => defineRoute({ method: 'GET', path: '/api/x', caller: 'visitor', cache: { ...cache, seconds }, handler })).toThrow(
      '1 second to 7 days',
    )
  })

  it.each([[[]], [['a,b']], [['has space']], [['x'.repeat(201)]], [Array.from({ length: 65 }, (_, i) => `t${i}`)]])(
    'refuses an answer with tags %j',
    async (tags) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const route = defineRoute({ method: 'GET', path: '/api/x', caller: 'visitor', cache: { seconds: 60, tags: () => tags }, handler })
      const response = await buildApp([route], testSettings).request('/api/x')
      expect(response.status).toBe(500)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
    },
  )
})

describe('tags a route adds from its answer', () => {
  const tagged = defineRoute({
    method: 'GET',
    path: '/api/test/tagged',
    caller: 'visitor',
    input: z.object({ n: z.string().regex(/^\d+$/).transform(Number) }),
    cache: { seconds: 60, tags: () => ['things'] },
    handler: ({ input, cacheTags }) => {
      cacheTags(Array.from({ length: input.n }, (_, i) => `thing:${i}`))
      cacheTags(['things', 'thing:0'])
      return { n: input.n }
    },
  })
  const plain = defineRoute({
    method: 'GET',
    path: '/api/test/plain',
    caller: 'visitor',
    handler: ({ cacheTags, imageHost }) => {
      cacheTags(['thing:1'])
      return { imageHost }
    },
  })
  const app = buildApp([tagged, plain], testSettings, { auth: untouchable, db: null })

  it('joins them to the route\'s own, once each', async () => {
    const response = await app.request('/api/test/tagged?n=2')
    expect(response.headers.get('vercel-cache-tag')).toBe('things,thing:0,thing:1')
  })

  it('keeps an answer with 64 tags, and nothing with more, which couldn\'t all be deleted', async () => {
    const at = await app.request('/api/test/tagged?n=63')
    expect(at.headers.get('vercel-cache-tag')?.split(',')).toHaveLength(64)
    const over = await app.request('/api/test/tagged?n=64')
    expect(over.status).toBe(200)
    expect(over.headers.get('cache-control')).toBe('private, no-store')
    expect(over.headers.has('vercel-cache-tag')).toBe(false)
  })

  it('does nothing on a route that doesn\'t cache, which gets the image host too', async () => {
    const response = await buildApp([plain], { ...testSettings, imageHost: 'img-staging.borrowedinstruction.com' }).request(
      '/api/test/plain',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ imageHost: 'img-staging.borrowedinstruction.com' })
    expect(await (await app.request('/api/test/plain')).json()).toEqual({ imageHost: null })
  })
})

describe('every cached route in the table', () => {
  const cached = routes.filter((route) => route.cache !== undefined)

  it('is a GET that anyone may call', () => {
    expect(cached.length).toBeGreaterThan(0)
    for (const route of cached) {
      expect([route.method, route.caller, route.signsIn]).toEqual(['GET', 'visitor', false])
    }
  })

  // Example requests for each cached route, and a stand-in network for any route that calls out.
  // Routes that read the database have theirs in read-route-examples.ts: their check runs against the
  // local Supabase (tests/db/read-routes.test.ts).
  const examples: Record<string, string> = { '/api/define': '/api/define?term=mirror' }

  it('has an example request for every cached route', () => {
    for (const route of cached) {
      expect(examples[route.path] ?? readRouteExamples[route.path], `add an example request for ${route.path}`).toBeDefined()
    }
  })

  it.each(cached.filter((route) => readRouteExamples[route.path] === undefined).map((route) => [route.path] as const))(
    '%s answers someone signed in exactly as a visitor, and sets no cookie',
    async (path) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({ en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'A thing.' }] }] }),
        ),
      )
      const example = examples[path]
      expect(example, `add an example request for ${path}`).toBeDefined()
      const app = buildApp(routes, testSettings, { auth: untouchable, db: null })
      const visitor = await app.request(example ?? path)
      const signedIn = await app.request(example ?? path, { headers: { Cookie: signedInCookies } })

      expect(visitor.status).toBe(200)
      expect(await signedIn.text()).toBe(await visitor.text())
      for (const response of [visitor, signedIn]) {
        expect(response.headers.getSetCookie()).toEqual([])
        expect(response.headers.has('vercel-cdn-cache-control')).toBe(true)
      }
    },
  )
})

describe('GET /api/define\'s tags', () => {
  it.each([
    ['mirror', ['define', 'define:mirror']],
    ['Ice Cream', ['define', 'define:ice%20cream']],
    ["don't", ['define', 'define:don%27t']],
    ['jack-o\'-lantern (x)!*~', ['define', 'define:jack-o%27-lantern%20%28x%29%21%2A%7E']],
    ['café', ['define', 'define:caf%C3%A9']],
    ['a'.repeat(200), ['define']],
  ])('tags %j with %j', async (term, tags) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
    const response = await buildApp(routes, testSettings).request(`/api/define?term=${encodeURIComponent(term)}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('vercel-cache-tag')).toBe(tags.join(','))
  })

  it('gives broken text no word tag, rather than failing', () => {
    // A request can't carry it (addresses decode to valid text), but the function never throws.
    expect(termTag('red\uD800')).toEqual([])
  })
})

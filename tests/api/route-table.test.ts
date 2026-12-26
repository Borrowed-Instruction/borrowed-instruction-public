import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ApiError } from '../../src/server/errors.js'
import { callers, defineRoute, methods, type Caller } from '../../src/server/routes/define-route.js'
import { routes } from '../../src/server/routes/index.js'
import { appWith, ownWrite } from './helpers.js'

describe('the route table', () => {
  it('lists every route once', () => {
    const keys = routes.map((route) => `${route.method} ${route.path}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it.each(routes.map((route) => [`${route.method} ${route.path}`, route] as const))(
    '%s declares a known method and caller',
    (_key, route) => {
      expect(methods).toContain(route.method)
      expect(callers).toContain(route.caller)
      expect(route.path.startsWith('/api/')).toBe(true)
    },
  )

  it('lists exactly the routes a signed-out visitor may call', () => {
    // Every route not on this list must refuse a visitor. Add to it only routes anyone may call.
    const forVisitors = [
      'GET /api/health',
      'GET /api/define',
      // The read routes (pull request 17): the public screens' data, cached for everyone.
      'GET /api/labels',
      'GET /api/field',
      'GET /api/images/:id',
      'GET /api/home',
      'GET /api/articles',
      'GET /api/articles/:id',
      'POST /api/auth/sign-in',
      // The code after a password or a link (pull request 28): it needs a live session, checked by the route.
      'POST /api/auth/code',
      'POST /api/auth/sign-out',
      'POST /api/auth/confirm',
      // Asking for a password-reset email (pull request 19): one answer whatever the address.
      'POST /api/auth/reset',
    ]
    const visitorRoutes = routes.filter((route) => route.caller === 'visitor')
    expect(visitorRoutes.map((route) => `${route.method} ${route.path}`).sort()).toEqual(forVisitors.sort())
  })

  it('lists exactly the routes that may sign people in and out', () => {
    // Only these may set the session cookies. Add to it only a new way to sign in.
    const signingIn = ['POST /api/auth/sign-in', 'POST /api/auth/code', 'POST /api/auth/sign-out', 'POST /api/auth/confirm']
    const found = routes.filter((route) => route.signsIn)
    expect(found.map((route) => `${route.method} ${route.path}`).sort()).toEqual(signingIn.sort())
  })

  it('lists exactly the routes that get signed links to R2 and the processor', () => {
    // Only these may sign links for an upload's files or call the processor.
    const withUploads = ['POST /api/uploads', 'POST /api/uploads/:id/check']
    const found = routes.filter((route) => route.uploads)
    expect(found.map((route) => `${route.method} ${route.path}`).sort()).toEqual(withUploads.sort())
  })

  it('lists exactly the routes that may check and set passwords', () => {
    // Only this may ask Supabase Auth whether a password is right, or set a new one.
    const found = routes.filter((route) => route.setsPassword)
    expect(found.map((route) => `${route.method} ${route.path}`)).toEqual(['PATCH /api/me'])
  })

  it('lists exactly the routes that may ask for reset emails', () => {
    const found = routes.filter((route) => route.resetsPasswords)
    expect(found.map((route) => `${route.method} ${route.path}`)).toEqual(['POST /api/auth/reset'])
  })

  it('lists exactly the routes that may turn two-factor sign-in on and off', () => {
    const found = routes.filter((route) => route.managesTwoFactor)
    expect(found.map((route) => `${route.method} ${route.path}`).sort()).toEqual([
      'DELETE /api/me/two-factor',
      'POST /api/me/two-factor',
      'PUT /api/me/two-factor',
    ])
  })

  it('lets only a write by someone signed in manage two-factor sign-in', () => {
    const handler = () => null
    const path = '/api/test/tf'
    for (const spec of [
      { method: 'GET', caller: 'curator' },
      { method: 'POST', caller: 'visitor' },
      { method: 'POST', caller: 'moderator' },
    ] as const) {
      expect(() => defineRoute({ ...spec, path, managesTwoFactor: true, handler })).toThrow('only a write by someone signed in may manage')
    }
    expect(() => defineRoute({ method: 'PUT', path, caller: 'curator', managesTwoFactor: true, handler })).not.toThrow()
  })

  it('has no moderators\' or founders\' routes yet', () => {
    // The moderation desk (pull request 29) brings the first. Each new one joins a list here.
    expect(routes.filter((route) => route.caller === 'moderator' || route.caller === 'founder')).toEqual([])
  })

  it('lets only a write by someone signed in set passwords, and only a POST anyone may call ask for reset emails', () => {
    const handler = () => null
    expect(() => defineRoute({ method: 'GET', path: '/api/test/pw', caller: 'curator', setsPassword: true, handler })).toThrow(
      'only a write by someone signed in may set passwords',
    )
    expect(() => defineRoute({ method: 'PATCH', path: '/api/test/pw', caller: 'visitor', setsPassword: true, handler })).toThrow(
      'only a write by someone signed in may set passwords',
    )
    expect(() => defineRoute({ method: 'PATCH', path: '/api/test/pw', caller: 'curator', setsPassword: true, handler })).not.toThrow()
    expect(() => defineRoute({ method: 'POST', path: '/api/test/rs', caller: 'curator', resetsPasswords: true, handler })).toThrow(
      'only a POST anyone may call may send reset links',
    )
    expect(() =>
      defineRoute({ method: 'POST', path: '/api/test/rs', caller: 'visitor', signsIn: true, resetsPasswords: true, handler }),
    ).toThrow('only a POST anyone may call may send reset links')
    expect(() => defineRoute({ method: 'POST', path: '/api/test/rs', caller: 'visitor', resetsPasswords: true, handler })).not.toThrow()
  })

  it('lets only a write by someone signed in use uploads', () => {
    const handler = () => null
    expect(() => defineRoute({ method: 'GET', path: '/api/test/up', caller: 'curator', uploads: true, handler })).toThrow('only a write')
    expect(() => defineRoute({ method: 'POST', path: '/api/test/up', caller: 'visitor', uploads: true, handler })).toThrow('only a write')
    expect(() => defineRoute({ method: 'POST', path: '/api/test/up', caller: 'curator', uploads: true, handler })).not.toThrow()
  })

  it('refuses to build an app that lists a route twice', () => {
    const route = defineRoute({ method: 'GET', path: '/api/twice', caller: 'visitor', handler: () => null })
    expect(() => appWith([route, route])).toThrow('lists GET /api/twice twice')
  })
})

describe('defineRoute', () => {
  const handler = () => null

  it('refuses a route that declares no caller', () => {
    const spec = { method: 'GET', path: '/api/no-caller', handler } as unknown as Parameters<typeof defineRoute>[0]
    expect(() => defineRoute(spec)).toThrow('every route must declare who may call it')
  })

  it('refuses an unknown caller or method', () => {
    expect(() => defineRoute({ method: 'GET', path: '/api/x', caller: 'everyone' as Caller, handler })).toThrow()
    expect(() => defineRoute({ method: 'TRACE' as 'GET', path: '/api/x', caller: 'visitor', handler })).toThrow()
  })

  it.each(['/health', '/api/', '/api/Health', '/api/health/', '/api/*', '/api/a/*', '/api/a//b', '/api/a/../b', '/api/a_b'])(
    'refuses the path %s',
    (path) => {
      expect(() => defineRoute({ method: 'GET', path: path as `/api/${string}`, caller: 'visitor', handler })).toThrow()
    },
  )

  it('refuses a path with :params but no params schema', () => {
    expect(() => defineRoute({ method: 'GET', path: '/api/images/:id', caller: 'visitor', handler })).toThrow(
      'needs a params schema',
    )
  })

  it('lets only a POST that anyone may call sign people in or out', () => {
    expect(() => defineRoute({ method: 'GET', path: '/api/x', caller: 'visitor', signsIn: true, handler })).toThrow(
      'a POST anyone may call',
    )
    expect(() => defineRoute({ method: 'POST', path: '/api/x', caller: 'curator', signsIn: true, handler })).toThrow(
      'a POST anyone may call',
    )
  })
})

describe('callers', () => {
  it('refuses a curator route to someone who isn\'t signed in, or while sign-in isn\'t connected', async () => {
    let ran = false
    const app = appWith([
      defineRoute({ method: 'GET', path: '/api/test/read', caller: 'curator', handler: () => ((ran = true), null) }),
    ])
    // appWith connects nothing, so sign-in isn't available.
    expect((await app.request('/api/test/read')).status).toBe(503)
    expect(ran).toBe(false)
  })

  // What each role may call is in tests/db/roles.test.ts, with the database deciding.
  it.each(['moderator', 'founder'] as const)("refuses a %s route while sign-in isn't connected", async (caller) => {
    let ran = false
    const app = appWith([
      defineRoute({ method: 'GET', path: '/api/test/read', caller, handler: () => ((ran = true), null) }),
      defineRoute({ method: 'POST', path: '/api/test/write', caller, handler: () => ((ran = true), null) }),
    ])
    expect((await app.request('/api/test/read')).status).toBe(503)
    expect((await app.request('/api/test/write', { method: 'POST', headers: ownWrite(), body: '{}' })).status).toBe(503)
    expect(ran).toBe(false)
  })
})

describe('params and input', () => {
  const app = appWith([
    defineRoute({
      method: 'GET',
      path: '/api/test/items/:id',
      caller: 'visitor',
      params: z.object({ id: z.string().regex(/^\d+$/) }),
      input: z.object({ after: z.coerce.number().int().min(0).optional() }),
      handler: ({ params, input }) => ({ id: params.id, after: input.after ?? null }),
    }),
  ])

  it('passes checked params and query to the route', async () => {
    const response = await app.request('/api/test/items/12?after=3&ignored=yes')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ id: '12', after: 3 })
  })

  it('answers "not found" for params that fail their schema', async () => {
    expect((await app.request('/api/test/items/abc')).status).toBe(404)
  })

  it('refuses a query that fails its schema', async () => {
    expect((await app.request('/api/test/items/12?after=-1')).status).toBe(400)
  })
})

describe('errors', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('answers a deliberate error with its own status and message', async () => {
    const app = appWith([
      defineRoute({
        method: 'GET',
        path: '/api/test/conflict',
        caller: 'visitor',
        handler: () => {
          throw new ApiError(409, 'Already there.')
        },
      }),
    ])
    const response = await app.request('/api/test/conflict')
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Already there.' })
  })

  it('answers any other error with a plain message and the request id, and keeps the details in the logs', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = appWith([
      defineRoute({
        method: 'GET',
        path: '/api/test/broken',
        caller: 'visitor',
        handler: () => {
          throw new Error('connection to db-internal.example refused, password=hunter2')
        },
      }),
    ])
    const response = await app.request('/api/test/broken')
    const text = await response.text()
    const requestId = response.headers.get('x-request-id')

    expect(response.status).toBe(500)
    expect(JSON.parse(text)).toEqual({ error: 'Something went wrong.', requestId })
    expect(text).not.toContain('db-internal')
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('at ')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(logged).toHaveBeenCalledOnce()
    expect(String(logged.mock.calls[0]?.[0])).toContain(String(requestId))
  })
})

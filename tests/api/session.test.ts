// The session step and the sign-in routes, with a stand-in for Supabase Auth: what reaches the
// browser, when the cookies change, and what each caller can reach. The same flows run against the
// real Supabase Auth in tests/db/auth.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../src/server/app.js'
import { accessCookie, readSessionCookies, refreshCookie } from '../../src/server/auth/cookies.js'
import type { Auth, SignedIn } from '../../src/server/auth/supabase-auth.js'
import { ApiError } from '../../src/server/errors.js'
import { confirm, reset, signIn, signOut } from '../../src/server/routes/auth.js'
import { updateMe } from '../../src/server/routes/me.js'
import { defineRoute, type Route } from '../../src/server/routes/define-route.js'
import { ownWrite, testSettings } from './helpers.js'

const ada = { userId: '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b', sessionId: '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d' }

const first: SignedIn = { tokens: { accessToken: 'access-1', refreshToken: 'refresh-1', expiresIn: 3600 }, session: ada }
const second: SignedIn = { tokens: { accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 3600 }, session: ada }

/** Supabase Auth, as far as these tests need: one person, one live session. */
function fakeAuth(changes: Partial<Auth> = {}) {
  const calls: string[] = []
  const auth: Auth = {
    signInWithPassword: async (_email, password) => (calls.push('signIn'), password === 'right' ? first : null),
    verifyEmailLink: async (tokenHash) => (calls.push('link'), tokenHash === 'good-link-hash' ? first : null),
    refresh: async (token) => (calls.push('refresh'), token === 'refresh-1' ? second : null),
    verify: async (token) => (calls.push('verify'), token === 'access-1' || token === 'access-2' ? ada : null),
    signOut: async (token) => void calls.push(`signOut ${token}`),
    requestPasswordReset: async (email) => void calls.push(`reset ${email}`),
    isPassword: async (token, password) => (calls.push(`isPassword ${token}`), password === 'right'),
    setPassword: async (token) => (calls.push(`setPassword ${token}`), 'set'),
    ...changes,
  }
  return { auth, calls }
}

const whoAmI = defineRoute({ method: 'GET', path: '/api/test/me', caller: 'curator', handler: () => ({ ok: true }) })
const failsAfterRefresh = defineRoute({
  method: 'GET',
  path: '/api/test/fails',
  caller: 'curator',
  handler: () => {
    throw new ApiError(409, 'Already there.')
  },
})
const publicRead = defineRoute({ method: 'GET', path: '/api/test/public', caller: 'visitor', handler: () => ({ ok: true }) })

const testRoutes: Route[] = [signIn, signOut, confirm, reset, updateMe, whoAmI, failsAfterRefresh, publicRead]
const appWithAuth = (auth: Auth | null, addresses: (string | null)[] = []) =>
  buildApp(testRoutes, testSettings, {
    auth: auth === null ? null : { forVisitor: (address) => (addresses.push(address), auth) },
    db: null,
  })

const cookie = (pairs: Record<string, string>) =>
  Object.entries(pairs)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')

const signedInCookies = cookie({ [accessCookie]: 'access-1', [refreshCookie]: 'refresh-1' })

describe('signing in', () => {
  it('sets two cookies the page can\'t read, on an answer nothing stores', async () => {
    const { auth } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/auth/sign-in', {
      method: 'POST',
      headers: ownWrite(),
      body: JSON.stringify({ email: 'ada@example.test', password: 'right' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ signedIn: true })
    expect(response.headers.getSetCookie()).toEqual([
      `${accessCookie}=access-1; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=3600`,
      `${refreshCookie}=refresh-1; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000`,
    ])
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('gives one answer for a wrong password or an unknown email, and sets nothing', async () => {
    const { auth } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/auth/sign-in', {
      method: 'POST',
      headers: ownWrite(),
      body: JSON.stringify({ email: 'nobody@example.test', password: 'wrong' }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'The email or password is wrong.' })
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('refuses a sign-in sent from another site, before asking Supabase Auth', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/auth/sign-in', {
      method: 'POST',
      headers: ownWrite({ Origin: 'https://elsewhere.example', 'Sec-Fetch-Site': 'cross-site' }),
      body: JSON.stringify({ email: 'ada@example.test', password: 'right' }),
    })
    expect(response.status).toBe(403)
    expect(calls).toEqual([])
  })

  it('signs in from an email link, once', async () => {
    const { auth } = fakeAuth()
    const app = appWithAuth(auth)
    const send = (tokenHash: string) =>
      app.request('/api/auth/confirm', { method: 'POST', headers: ownWrite(), body: JSON.stringify({ tokenHash, type: 'recovery' }) })
    const good = await send('good-link-hash')
    expect(good.status).toBe(200)
    expect(good.headers.getSetCookie()).toHaveLength(2)
    const used = await send('used-link-hash')
    expect(used.status).toBe(400)
    expect(used.headers.getSetCookie()).toEqual([])
  })

  it('accepts only the email links it knows', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/auth/confirm', {
      method: 'POST',
      headers: ownWrite(),
      body: JSON.stringify({ tokenHash: 'good-link-hash', type: 'signup' }),
    })
    expect(response.status).toBe(400)
    expect(calls).toEqual([])
  })
})

describe('signing in over a session the browser holds', () => {
  const bea = { userId: '7a2e3d4c-5b6f-4a70-9b8c-0d1e2f3a4b5c', sessionId: '1b2c3d4e-5f6a-4b7c-9d8e-9f0a1b2c3d4e' }
  const beas: SignedIn = { tokens: { accessToken: 'access-b', refreshToken: 'refresh-b', expiresIn: 3600 }, session: bea }
  const signInAs = (auth: Auth, path: '/api/auth/sign-in' | '/api/auth/confirm', body: unknown) =>
    appWithAuth(auth).request(path, { method: 'POST', headers: ownWrite({ Cookie: signedInCookies }), body: JSON.stringify(body) })

  it('ends the session it replaces, after the new one is made', async () => {
    const { auth, calls } = fakeAuth({ signInWithPassword: async () => beas })
    const response = await signInAs(auth, '/api/auth/sign-in', { email: 'bea@example.test', password: 'right' })
    expect(response.status).toBe(200)
    expect(calls).toEqual(['verify', 'signOut access-1'])
    expect(readSessionCookies(response.headers.getSetCookie().map((set) => set.split(';')[0]).join('; '))).toMatchObject({
      access: 'access-b',
      refresh: 'refresh-b',
    })
  })

  it('does the same from an email link', async () => {
    const { auth, calls } = fakeAuth({ verifyEmailLink: async () => beas })
    const response = await signInAs(auth, '/api/auth/confirm', { tokenHash: 'good-link-hash', type: 'invite' })
    expect(response.status).toBe(200)
    expect(calls).toContain('signOut access-1')
  })

  it('leaves the held session alone when the new sign-in fails', async () => {
    const { auth, calls } = fakeAuth()
    const response = await signInAs(auth, '/api/auth/sign-in', { email: 'bea@example.test', password: 'wrong' })
    expect(response.status).toBe(400)
    expect(calls.some((call) => call.startsWith('signOut'))).toBe(false)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('keeps the new session if Supabase Auth can\'t end the old one', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { auth } = fakeAuth({
      signInWithPassword: async () => beas,
      signOut: async () => {
        throw new Error('Auth is down')
      },
    })
    const response = await signInAs(auth, '/api/auth/sign-in', { email: 'bea@example.test', password: 'right' })
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie()).toHaveLength(2)
    quiet.mockRestore()
  })
})

describe('changing a password with the current one (PATCH /api/me)', () => {
  const change = (auth: Auth, body: unknown) =>
    appWithAuth(auth).request('/api/me', { method: 'PATCH', headers: ownWrite({ Cookie: signedInCookies }), body: JSON.stringify(body) })
  const twelve = 'a long new password'

  it('asks Supabase Auth to check the current one, then sets the new one, as the signed-in person', async () => {
    const { auth, calls } = fakeAuth()
    const response = await change(auth, { password: twelve, currentPassword: 'right' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ passwordSet: true })
    expect(calls).toEqual(['verify', 'isPassword access-1', 'setPassword access-1'])
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('sets nothing when the current one is wrong', async () => {
    const { auth, calls } = fakeAuth()
    const response = await change(auth, { password: twelve, currentPassword: 'wrong' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Your current password is wrong.' })
    expect(calls).not.toContain('setPassword access-1')
  })

  it.each([
    ['same', 400, "That's already your password."],
    ['weak', 400, 'Choose a longer password: at least 12 characters.'],
    ['refused', 401, 'Sign in again, then try once more.'],
  ] as const)('says so when Supabase Auth answers %s', async (result, status, message) => {
    const { auth } = fakeAuth({ setPassword: async () => result })
    const response = await change(auth, { password: twelve, currentPassword: 'right' })
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error: message })
  })

  it.each([
    ['a password under 12 characters', { password: 'eleven char', currentPassword: 'right' }],
    ['a password over 72 bytes', { password: 'é'.repeat(37), currentPassword: 'right' }],
    ['two changes at once', { handle: 'ada27', password: twelve, currentPassword: 'right' }],
    ['a field it doesn\'t know', { password: twelve, currentPassword: 'right', email: 'new@example.test' }],
    ['nothing', {}],
  ])('refuses %s before asking anyone', async (_case, body) => {
    const { auth, calls } = fakeAuth()
    const response = await change(auth, body)
    expect(response.status).toBe(400)
    expect(calls).toEqual(['verify'])
  })

  it('refuses someone who isn\'t signed in', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/me', {
      method: 'PATCH',
      headers: ownWrite(),
      body: JSON.stringify({ password: twelve, currentPassword: 'right' }),
    })
    expect(response.status).toBe(401)
    expect(calls).toEqual([])
  })
})

describe('asking for a password reset', () => {
  const ask = (auth: Auth | null, email: string, cookies = '') =>
    appWithAuth(auth).request('/api/auth/reset', {
      method: 'POST',
      headers: ownWrite(cookies ? { Cookie: cookies } : {}),
      body: JSON.stringify({ email }),
    })

  it('asks Supabase Auth for the email, and answers the same whatever happens', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { auth, calls } = fakeAuth()
    const failing = fakeAuth({
      requestPasswordReset: async () => {
        throw new Error('Auth is down')
      },
    })
    const answers = [await ask(auth, 'ada@example.test'), await ask(failing.auth, 'nobody@example.test')]
    for (const response of answers) {
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ requested: true })
      expect(response.headers.getSetCookie()).toEqual([])
    }
    await vi.waitFor(() => expect(calls).toEqual(['reset ada@example.test']))
    quiet.mockRestore()
  })

  it('never reads the session cookies', async () => {
    const { auth, calls } = fakeAuth()
    const response = await ask(auth, 'ada@example.test', signedInCookies)
    expect(response.status).toBe(200)
    await vi.waitFor(() => expect(calls).toEqual(['reset ada@example.test']))
  })

  it('refuses something that isn\'t an email address', async () => {
    const { auth, calls } = fakeAuth()
    expect((await ask(auth, 'not an address')).status).toBe(400)
    expect(calls).toEqual([])
  })

  it('answers 503 while sign-in isn\'t connected', async () => {
    expect((await ask(null, 'ada@example.test')).status).toBe(503)
  })
})

describe('the session step', () => {
  it('lets a live session through, and changes no cookies', async () => {
    const { auth } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/test/me', { headers: { Cookie: signedInCookies } })
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('refuses someone with no session, and sets nothing', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/test/me')
    expect(response.status).toBe(401)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(calls).toEqual([])
  })

  it('swaps a run-out access token for new cookies, on an answer nothing stores', async () => {
    const { auth } = fakeAuth()
    // The browser drops the access cookie when it runs out, and sends only the refresh token.
    const response = await appWithAuth(auth).request('/api/test/me', {
      headers: { Cookie: cookie({ [refreshCookie]: 'refresh-1' }) },
    })
    expect(response.status).toBe(200)
    const set = response.headers.getSetCookie()
    expect(set[0]).toMatch(new RegExp(`^${accessCookie}=access-2;`))
    expect(set[1]).toMatch(new RegExp(`^${refreshCookie}=refresh-2;`))
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('keeps the new cookies on an error answer, so a refresh is never lost', async () => {
    const { auth } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/test/fails', {
      headers: { Cookie: cookie({ [accessCookie]: 'not-live', [refreshCookie]: 'refresh-1' }) },
    })
    expect(response.status).toBe(409)
    expect(response.headers.getSetCookie()).toHaveLength(2)
    expect(response.headers.getSetCookie()[1]).toContain('refresh-2')
  })

  it('takes away cookies that no longer work', async () => {
    const { auth } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/test/me', {
      headers: { Cookie: cookie({ [accessCookie]: 'forged', [refreshCookie]: 'forged-too' }) },
    })
    expect(response.status).toBe(401)
    expect(response.headers.getSetCookie()).toEqual([
      `${accessCookie}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      `${refreshCookie}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    ])
  })

  it('trusts neither of two cookies with the same name', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/test/me', {
      headers: { Cookie: `${accessCookie}=access-1; ${accessCookie}=planted` },
    })
    expect(response.status).toBe(401)
    expect(calls).toEqual([])
    expect(response.headers.getSetCookie()).toHaveLength(2)
  })

  it('keeps the cookies when Supabase Auth can\'t be reached, so nobody is signed out by an outage', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { auth } = fakeAuth({
      verify: async () => {
        throw new Error('fetch failed')
      },
    })
    const response = await appWithAuth(auth).request('/api/test/me', { headers: { Cookie: signedInCookies } })
    expect(response.status).toBe(500)
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('never runs for a route anyone may call, so its answer can\'t depend on who asks', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/test/public', { headers: { Cookie: signedInCookies } })
    expect(response.status).toBe(200)
    expect(calls).toEqual([])
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('answers 503 while sign-in isn\'t connected', async () => {
    const response = await appWithAuth(null).request('/api/test/me', { headers: { Cookie: signedInCookies } })
    expect(response.status).toBe(503)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })
})

describe('the visitor\'s address', () => {
  it('goes to Supabase Auth with each call, from the address Vercel saw', async () => {
    const { auth } = fakeAuth()
    const addresses: (string | null)[] = []
    await appWithAuth(auth, addresses).request('/api/test/me', {
      headers: { Cookie: signedInCookies, 'X-Real-IP': '203.0.113.7' },
    })
    expect(addresses).toEqual(['203.0.113.7'])
  })

  it('is left out when there isn\'t a real one', async () => {
    const { auth } = fakeAuth()
    const addresses: (string | null)[] = []
    const app = appWithAuth(auth, addresses)
    await app.request('/api/test/me', { headers: { Cookie: signedInCookies } })
    await app.request('/api/test/me', { headers: { Cookie: signedInCookies, 'X-Real-IP': 'evil.example, 1.2.3.4' } })
    expect(addresses).toEqual([null, null])
  })
})

describe('signing out', () => {
  it('ends the session in Supabase Auth and clears the cookies', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/auth/sign-out', {
      method: 'POST',
      headers: ownWrite({ Cookie: signedInCookies }),
      body: '{}',
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ signedIn: false })
    expect(calls).toContain('signOut access-1')
    expect(response.headers.getSetCookie().every((set) => set.endsWith('Max-Age=0'))).toBe(true)
  })

  it('refreshes first if it must, so the session that ends is the live one', async () => {
    const { auth, calls } = fakeAuth()
    await appWithAuth(auth).request('/api/auth/sign-out', {
      method: 'POST',
      headers: ownWrite({ Cookie: cookie({ [refreshCookie]: 'refresh-1' }) }),
      body: '{}',
    })
    expect(calls).toContain('signOut access-2')
  })

  it('clears the cookies even when Supabase Auth can\'t be reached, and says it failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { auth } = fakeAuth({
      signOut: async () => {
        throw new Error('fetch failed')
      },
    })
    const response = await appWithAuth(auth).request('/api/auth/sign-out', {
      method: 'POST',
      headers: ownWrite({ Cookie: signedInCookies }),
      body: '{}',
    })
    expect(response.status).toBe(500)
    expect(response.headers.getSetCookie()).toHaveLength(2)
    expect(response.headers.getSetCookie().every((set) => set.endsWith('Max-Age=0'))).toBe(true)
    vi.restoreAllMocks()
  })

  it('still clears the cookies when there was no session', async () => {
    const { auth, calls } = fakeAuth()
    const response = await appWithAuth(auth).request('/api/auth/sign-out', { method: 'POST', headers: ownWrite(), body: '{}' })
    expect(response.status).toBe(200)
    expect(calls.some((call) => call.startsWith('signOut'))).toBe(false)
    expect(response.headers.getSetCookie()).toHaveLength(2)
  })
})

describe('reading the cookies', () => {
  it('reads BI\'s two cookies and ignores the rest', () => {
    expect(readSessionCookies(`other=1; ${accessCookie}=a.b.c; ${refreshCookie}=r1`)).toEqual({
      access: 'a.b.c',
      refresh: 'r1',
      broken: false,
    })
  })

  it('refuses a value that isn\'t shaped like a token', () => {
    expect(readSessionCookies(`${accessCookie}=a b<script>`)).toEqual({ access: undefined, refresh: undefined, broken: true })
  })
})

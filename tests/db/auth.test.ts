// Signing in, staying signed in and signing out, against the local Supabase: its real Auth, its
// database and its test mailbox. The API is built exactly as api/index.ts builds it.
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { GoTrueClient } from '@supabase/auth-js'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest'
import { buildApp } from '../../src/server/app.js'
import { accessCookie, refreshCookie } from '../../src/server/auth/cookies.js'
import { createAuth } from '../../src/server/auth/supabase-auth.js'
import { createDatabase, type Database } from '../../src/server/db/database.js'
import { routes } from '../../src/server/routes/index.js'
import { closeBiAppLogin, codeFor, connectAsOwner, openBiAppLogin } from './helpers.js'

const local = inject('localSupabase')
const origin = 'http://localhost:5173'

let owner: pg.Client
let db: Database
let app: ReturnType<typeof buildApp>
const madeUsers: string[] = []

// Supabase Auth's admin side, with the local secret key: only these tests use it, to make people.
const authClient = (key: string) =>
  new GoTrueClient({
    url: `${local.apiUrl}/auth/v1`,
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  })
const admin = () => authClient(local.secretKey).admin

type Person = { email: string; password: string; id: string }

// A made-up password, long enough for Supabase Auth's 12 characters.
const newPasswordFor = () => randomBytes(18).toString('base64url')

async function makePerson(): Promise<Person> {
  const email = `${randomUUID()}@example.test`
  const password = newPasswordFor()
  const { data, error } = await admin().createUser({ email, password, email_confirm: true })
  if (error || !data.user) throw error ?? new Error('No user made')
  madeUsers.push(data.user.id)
  return { email, password, id: data.user.id }
}

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner) })
  app = buildApp(
    routes,
    { allowedOrigins: new Set([origin]) },
    { auth: createAuth({ url: local.apiUrl, secretKey: local.secretKey }), db },
  )
})

afterAll(async () => {
  for (const id of madeUsers) await admin().deleteUser(id)
  // BI's own rows outlive the Auth accounts on purpose; remove the test ones.
  await owner.query('delete from public.rate_limits where user_id = any($1::uuid[])', [madeUsers])
  await owner.query('delete from public.retired_handles where user_id = any($1::uuid[])', [madeUsers])
  await owner.query('delete from public.users where id = any($1::uuid[])', [madeUsers])
  await db?.close()
  await closeBiAppLogin(owner)
  await owner.end()
})

// What a browser would send back: the cookies the last answer set, minus the cleared ones.
function cookiesFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((set) => set.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ')
}

function cookieValue(cookies: string, name: string): string {
  const pair = cookies.split('; ').find((part) => part.startsWith(`${name}=`))
  return pair?.slice(name.length + 1) ?? ''
}

const post = (path: string, body: unknown, cookies = '') =>
  app.request(path, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookies ? { Cookie: cookies } : {}) },
    body: JSON.stringify(body),
  })

const me = (cookies = '') => app.request('/api/me', cookies ? { headers: { Cookie: cookies } } : {})

const patchMe = (body: unknown, cookies: string) =>
  app.request('/api/me', {
    method: 'PATCH',
    headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookies },
    body: JSON.stringify(body),
  })

const handleIn = async (response: Response) => ((await response.json()) as { handle: string }).handle

async function signedIn(person: Person): Promise<string> {
  const response = await post('/api/auth/sign-in', { email: person.email, password: person.password })
  expect(response.status).toBe(200)
  return cookiesFrom(response)
}

describe('signing in', () => {
  it('works with the right password, and the session cookies can\'t be read by the page', async () => {
    const ada = await makePerson()
    const response = await post('/api/auth/sign-in', { email: ada.email, password: ada.password })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ signedIn: true })
    const set = response.headers.getSetCookie()
    expect(set).toHaveLength(2)
    for (const cookie of set) {
      expect(cookie).toMatch(/^__Host-bi-(access|refresh)=[A-Za-z0-9._-]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=\d+$/)
    }
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const ada = await makePerson()
    const wrong = await post('/api/auth/sign-in', { email: ada.email, password: 'not-the-password' })
    const unknown = await post('/api/auth/sign-in', { email: `${randomUUID()}@example.test`, password: 'whatever' })
    expect(wrong.status).toBe(400)
    expect(unknown.status).toBe(400)
    expect(await wrong.json()).toEqual(await unknown.json())
    expect(wrong.headers.getSetCookie()).toEqual([])
  })
})

describe('GET /api/me', () => {
  it('answers for the signed-in person, checked by Supabase Auth and by the database', async () => {
    const cookies = await signedIn(await makePerson())
    const response = await me(cookies)
    expect(response.status).toBe(200)
    const body = (await response.json()) as Record<string, unknown>
    expect(body).toEqual({
      signedIn: true,
      handle: expect.stringMatching(/^[a-z]+[0-9]+$/),
      role: 'curator',
      status: 'active',
      twoFactor: false,
      roleReady: false,
      activityUnseen: expect.any(Number),
    })
  })

  it('refuses someone who isn\'t signed in', async () => {
    expect((await me()).status).toBe(401)
  })

  it('refuses a forged access token, and takes the cookie away', async () => {
    const cookies = await signedIn(await makePerson())
    const [header, payload] = cookieValue(cookies, accessCookie).split('.')
    // The real person and session, signed with a key that isn't Supabase's, or not signed at all.
    const wrongKey = createHmac('sha256', 'not-the-real-signing-key').update(`${header}.${payload}`).digest('base64url')
    const unsigned = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${payload}.`
    for (const forged of [`${header}.${payload}.${wrongKey}`, unsigned]) {
      const response = await me(`${accessCookie}=${forged}`)
      expect(response.status).toBe(401)
      expect(response.headers.getSetCookie().every((set) => set.endsWith('Max-Age=0'))).toBe(true)
    }
  })

  it('refuses a made-up refresh token', async () => {
    const response = await me(`${refreshCookie}=${randomBytes(9).toString('base64url')}`)
    expect(response.status).toBe(401)
  })
})

describe('POST /api/me/handle', () => {
  it('draws a new username, which GET /api/me then shows, three times a day', async () => {
    const cookies = await signedIn(await makePerson())
    const before = ((await (await me(cookies)).json()) as { handle: string }).handle
    const drawn = await post('/api/me/handle', {}, cookies)
    expect(drawn.status).toBe(200)
    const { handle } = (await drawn.json()) as { handle: string }
    expect(handle).toMatch(/^[a-z]+[0-9]+$/)
    expect(handle).not.toBe(before)
    expect(((await (await me(cookies)).json()) as { handle: string }).handle).toBe(handle)

    await post('/api/me/handle', {}, cookies)
    await post('/api/me/handle', {}, cookies)
    const fourth = await post('/api/me/handle', {}, cookies)
    expect(fourth.status).toBe(429)
    expect(await fourth.json()).toEqual({ error: "That's enough username changes for today. Try again tomorrow." })
  })

  it('refuses someone who isn\'t signed in', async () => {
    expect((await post('/api/me/handle', {})).status).toBe(401)
  })
})

describe('staying signed in', () => {
  it('swaps a run-out access token for new cookies, which then work', async () => {
    const cookies = await signedIn(await makePerson())
    // The browser drops the access cookie when it runs out, and sends only the refresh token.
    const refreshOnly = `${refreshCookie}=${cookieValue(cookies, refreshCookie)}`
    const response = await me(refreshOnly)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const renewed = cookiesFrom(response)
    expect(cookieValue(renewed, refreshCookie)).not.toBe(cookieValue(cookies, refreshCookie))
    expect((await me(renewed)).status).toBe(200)
  })

  it('swaps an access token that no longer works, too', async () => {
    const cookies = await signedIn(await makePerson())
    const response = await me(`${accessCookie}=not.a.token; ${refreshCookie}=${cookieValue(cookies, refreshCookie)}`)
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie()).toHaveLength(2)
  })
})

describe('signing out', () => {
  it('ends the session everywhere: neither old cookie works afterwards', async () => {
    const cookies = await signedIn(await makePerson())
    const response = await post('/api/auth/sign-out', {}, cookies)
    expect(response.status).toBe(200)
    expect(response.headers.getSetCookie().every((set) => set.endsWith('Max-Age=0'))).toBe(true)
    expect((await me(`${accessCookie}=${cookieValue(cookies, accessCookie)}`)).status).toBe(401)
    expect((await me(`${refreshCookie}=${cookieValue(cookies, refreshCookie)}`)).status).toBe(401)
  })

  it('cuts someone off at once when their session is ended for them', async () => {
    const ada = await makePerson()
    const cookies = await signedIn(ada)
    expect((await me(cookies)).status).toBe(200)
    await owner.query('delete from auth.sessions where user_id = $1', [ada.id])
    expect((await me(cookies)).status).toBe(401)
  })

  it('refuses someone who has been banned', async () => {
    const ada = await makePerson()
    const cookies = await signedIn(ada)
    await admin().updateUserById(ada.id, { ban_duration: '24h' })
    expect((await me(cookies)).status).toBe(401)
  })

  it('is refused by the database too, if the API\'s own check were ever fooled', async () => {
    // The second lock. Here the session step believes any token, and names a real person with a
    // session that doesn't exist. The database looks the session up for itself, and says no.
    const ada = await makePerson()
    const real = createAuth({ url: local.apiUrl, secretKey: local.secretKey }).forVisitor(null)
    const believesAnything = {
      ...real,
      verify: async () => ({
        session: { userId: ada.id, sessionId: randomUUID() },
        twoFactor: { on: null, unfinished: [], codeGiven: false },
      }),
    }
    const fooled = buildApp(routes, { allowedOrigins: new Set([origin]) }, { auth: { forVisitor: () => believesAnything }, db })
    const response = await fooled.request('/api/me', { headers: { Cookie: `${accessCookie}=anything` } })
    expect(response.status).toBe(401)
  })
})

// Supabase Auth sends its emails to the local test mailbox, Mailpit. This finds the newest one to
// an address and reads the token from BI's link in it.
async function linkIn(email: string): Promise<{ tokenHash: string; type: string }> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const search = await fetch(`${local.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)
    const { messages } = (await search.json()) as { messages: { ID: string }[] }
    const newest = messages[0]
    if (newest !== undefined) {
      const message = (await (await fetch(`${local.mailpitUrl}/api/v1/message/${newest.ID}`)).json()) as { HTML: string }
      const link = /\/confirm#token_hash=([A-Za-z0-9_-]+)&(?:amp;)?type=([a-z_]+)/.exec(message.HTML)
      if (link?.[1] && link[2]) return { tokenHash: link[1], type: link[2] }
      throw new Error('The email has no BI confirm link in it.')
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`No email reached ${email}.`)
}

describe('email links', () => {
  it('a password-reset link signs the person in, once', async () => {
    const ada = await makePerson()
    const { error } = await authClient(local.publishableKey).resetPasswordForEmail(ada.email)
    expect(error).toBeNull()
    const link = await linkIn(ada.email)
    expect(link.type).toBe('recovery')

    const response = await post('/api/auth/confirm', link)
    expect(response.status).toBe(200)
    expect((await me(cookiesFrom(response))).status).toBe(200)

    const again = await post('/api/auth/confirm', link)
    expect(again.status).toBe(400)
    expect(again.headers.getSetCookie()).toEqual([])
  })

  it('an invitation link signs the new person in', async () => {
    const email = `${randomUUID()}@example.test`
    const { data, error } = await admin().inviteUserByEmail(email)
    expect(error).toBeNull()
    if (data.user) madeUsers.push(data.user.id)
    const link = await linkIn(email)
    expect(link.type).toBe('invite')

    const response = await post('/api/auth/confirm', link)
    expect(response.status).toBe(200)
    expect((await me(cookiesFrom(response))).status).toBe(200)
  })

  it('refuses a link sent as the wrong kind', async () => {
    const ada = await makePerson()
    await authClient(local.publishableKey).resetPasswordForEmail(ada.email)
    const link = await linkIn(ada.email)
    expect((await post('/api/auth/confirm', { ...link, type: 'invite' })).status).toBe(400)
  })
})

describe('accounts come only from invites (decided 2026-11-28)', () => {
  it('nobody can make an account by calling Supabase Auth directly', async () => {
    const email = `${randomUUID()}@example.test`
    const visitor = authClient(local.publishableKey)
    const signUp = await visitor.signUp({ email, password: newPasswordFor() })
    expect(signUp.error?.code).toBe('signup_disabled')
    const magicLink = await visitor.signInWithOtp({ email, options: { shouldCreateUser: true } })
    expect(magicLink.error?.code).toBe('signup_disabled')
    const anonymous = await visitor.signInAnonymously()
    expect(anonymous.error?.code).toBe('anonymous_provider_disabled')
    const { rows } = await owner.query('select count(*)::int as n from auth.users where email = $1', [email])
    expect(rows[0]?.n).toBe(0)
  })

  it('an invite sent from the dashboard still works, and its link sets a username and a password', async () => {
    const email = `${randomUUID()}@example.test`
    const { data, error } = await admin().inviteUserByEmail(email)
    expect(error).toBeNull()
    if (data.user) madeUsers.push(data.user.id)

    const confirmed = await post('/api/auth/confirm', await linkIn(email))
    expect(confirmed.status).toBe(200)
    const cookies = cookiesFrom(confirmed)

    const password = newPasswordFor()
    const setPassword = await patchMe({ password }, cookies)
    expect(setPassword.status).toBe(200)
    expect(await setPassword.json()).toEqual({ passwordSet: true })

    const wanted = `Invited${Math.floor(Math.random() * 1e9)}`
    const named = await patchMe({ handle: ` ${wanted} ` }, cookies)
    expect(named.status).toBe(200)
    expect(await handleIn(named)).toBe(wanted.toLowerCase())

    // The session the link made goes on working, and the new password signs in elsewhere.
    expect(await handleIn(await me(cookies))).toBe(wanted.toLowerCase())
    expect((await post('/api/auth/sign-in', { email, password })).status).toBe(200)
  })
})

describe('a password reset', () => {
  it('answers the same for an address with an account and one without, and emails only the first', async () => {
    const ada = await makePerson()
    const nobody = `${randomUUID()}@example.test`
    const known = await post('/api/auth/reset', { email: ada.email })
    const unknown = await post('/api/auth/reset', { email: nobody })
    expect(known.status).toBe(200)
    expect(unknown.status).toBe(200)
    expect(await known.json()).toEqual(await unknown.json())
    expect((await linkIn(ada.email)).type).toBe('recovery')
    const search = await fetch(`${local.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${nobody}"`)}`)
    expect(((await search.json()) as { messages: unknown[] }).messages).toEqual([])
  })

  it('signs the person in from its link, sets a new password without the old one, and ends their other sessions', async () => {
    const ada = await makePerson()
    const elsewhere = await signedIn(ada)
    expect((await post('/api/auth/reset', { email: ada.email })).status).toBe(200)
    const confirmed = await post('/api/auth/confirm', await linkIn(ada.email))
    expect(confirmed.status).toBe(200)
    const cookies = cookiesFrom(confirmed)

    const password = newPasswordFor()
    expect((await patchMe({ password }, cookies)).status).toBe(200)
    expect((await me(cookies)).status).toBe(200)
    expect((await me(elsewhere)).status).toBe(401)
    expect((await post('/api/auth/sign-in', { email: ada.email, password: ada.password })).status).toBe(400)
    expect((await post('/api/auth/sign-in', { email: ada.email, password })).status).toBe(200)
  })
})

describe('changing a password while signed in', () => {
  it('needs the current password, keeps this session and ends the others', async () => {
    const ada = await makePerson()
    const here = await signedIn(ada)
    const elsewhere = await signedIn(ada)
    const password = newPasswordFor()

    const withoutCurrent = await patchMe({ password }, here)
    expect(withoutCurrent.status).toBe(403)
    expect(await withoutCurrent.json()).toEqual({ error: 'Type your current password too.' })

    const wrongCurrent = await patchMe({ password, currentPassword: 'not the password' }, here)
    expect(wrongCurrent.status).toBe(400)
    expect(await wrongCurrent.json()).toEqual({ error: 'Your current password is wrong.' })

    const changed = await patchMe({ password, currentPassword: ada.password }, here)
    expect(changed.status).toBe(200)
    expect((await me(here)).status).toBe(200)
    expect((await me(elsewhere)).status).toBe(401)
    expect((await post('/api/auth/sign-in', { email: ada.email, password })).status).toBe(200)
  })

  it('leaves no session behind from checking the current password', async () => {
    const ada = await makePerson()
    const here = await signedIn(ada)
    // The same password again: Auth changes nothing, so it ends no sessions itself.
    const same = await patchMe({ password: ada.password, currentPassword: ada.password }, here)
    expect(same.status).toBe(400)
    expect(await same.json()).toEqual({ error: "That's already your password." })
    const { rows } = await owner.query('select count(*)::int as n from auth.sessions where user_id = $1', [ada.id])
    expect(rows[0]?.n).toBe(1)
  })

  it('is refused by Supabase Auth itself under 12 characters, for anyone calling it directly', async () => {
    const ada = await makePerson()
    const here = await signedIn(ada)
    const response = await fetch(`${local.apiUrl}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        apikey: local.publishableKey,
        Authorization: `Bearer ${cookieValue(here, accessCookie)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ password: 'eleven char' }),
    })
    expect(response.status).toBe(422)
  })
})

describe('a typed username, through the API', () => {
  it('is saved in lowercase, and shown by GET /api/me', async () => {
    const cookies = await signedIn(await makePerson())
    const wanted = `Ada${Math.floor(Math.random() * 1e9)}`
    const response = await patchMe({ handle: wanted }, cookies)
    expect(response.status).toBe(200)
    expect(await handleIn(response)).toBe(wanted.toLowerCase())
    expect(await handleIn(await me(cookies))).toBe(wanted.toLowerCase())
  })

  it('answers the same for a name that\'s taken, given up or kept back', async () => {
    const bea = await signedIn(await makePerson())
    const beasName = await handleIn(await me(bea))
    const cookies = await signedIn(await makePerson())
    const before = await handleIn(await me(cookies))
    await patchMe({ handle: `given${Math.floor(Math.random() * 1e9)}` }, cookies)
    for (const handle of [beasName, before, 'admin', 'Support2']) {
      const response = await patchMe({ handle }, cookies)
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error: "That username isn't available. Try another." })
    }
  })

  it('refuses the wrong shape before asking the database', async () => {
    const cookies = await signedIn(await makePerson())
    for (const handle of ['ab', '9lives', 'ada_27', 'a'.repeat(25)]) expect((await patchMe({ handle }, cookies)).status).toBe(400)
  })

  it('counts toward the same three changes a day as drawing one', async () => {
    const cookies = await signedIn(await makePerson())
    await post('/api/me/handle', {}, cookies)
    await post('/api/me/handle', {}, cookies)
    expect((await patchMe({ handle: `third${Math.floor(Math.random() * 1e9)}` }, cookies)).status).toBe(200)
    const fourth = await patchMe({ handle: `fourth${Math.floor(Math.random() * 1e9)}` }, cookies)
    expect(fourth.status).toBe(429)
    expect(await fourth.json()).toEqual({ error: "That's enough username changes for today. Try again tomorrow." })
  })
})

describe('signing in over another account\'s session', () => {
  it('ends that session', async () => {
    const ada = await makePerson()
    const bea = await makePerson()
    const adas = await signedIn(ada)
    const response = await post('/api/auth/sign-in', { email: bea.email, password: bea.password }, adas)
    expect(response.status).toBe(200)
    expect((await me(adas)).status).toBe(401)
    expect((await me(cookiesFrom(response))).status).toBe(200)
  })
})

describe('two-factor sign-in, with real codes', () => {
  const send = (method: string, path: string, body: unknown, cookies: string) =>
    app.request(path, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookies },
      body: JSON.stringify(body),
    })
  const twoFactor = '/api/me/two-factor'
  const meNow = async (cookies: string) => (await (await me(cookies)).json()) as { handle: string; twoFactor: boolean; role: string; roleReady: boolean }

  /** Turns it on for someone signed in, as the Account panel does, and answers the key and their new cookies. */
  async function turnOn(person: Person, cookies: string): Promise<{ key: string; cookies: string }> {
    const started = await send('POST', twoFactor, { currentPassword: person.password }, cookies)
    expect(started.status).toBe(200)
    const { key } = (await started.json()) as { key: string }
    const on = await send('PUT', twoFactor, { code: codeFor(key) }, cookies)
    expect(on.status).toBe(200)
    return { key, cookies: cookiesFrom(on) }
  }
  /** Signs in with the password, then the code. */
  async function signedInWithCode(person: Person, key: string): Promise<string> {
    const half = cookiesFrom(await post('/api/auth/sign-in', { email: person.email, password: person.password }))
    const whole = await post('/api/auth/code', { code: codeFor(key) }, half)
    expect(whole.status).toBe(200)
    return cookiesFrom(whole)
  }
  const wrongFor = (key: string) => (codeFor(key) === '000000' ? '111111' : '000000')

  it('is turned on with the password and a first code, and ends the person\'s other sessions', async () => {
    const ada = await makePerson()
    const here = await signedIn(ada)
    const elsewhere = await signedIn(ada)
    expect((await send('POST', twoFactor, { currentPassword: 'not the password' }, here)).status).toBe(400)

    const started = await send('POST', twoFactor, { currentPassword: ada.password }, here)
    const text = await started.text()
    // Auth's picture of the code is 460 KB; BI's answer is only its squares.
    expect(text.length).toBeLessThan(16_000)
    const setup = JSON.parse(text) as { key: string; qr: string[] }
    expect(setup.key).toMatch(/^[A-Z2-7]{32}$/)
    expect(setup.qr.every((row) => row.length === setup.qr.length && /^[01]+$/.test(row))).toBe(true)
    // A QR code's corner: seven black squares in a row, then a white one.
    expect(setup.qr[0]?.startsWith('11111110')).toBe(true)

    // Until a code is given, nothing has changed.
    expect((await meNow(here)).twoFactor).toBe(false)
    expect((await send('PUT', twoFactor, { code: wrongFor(setup.key) }, here)).status).toBe(400)
    expect((await meNow(elsewhere)).twoFactor).toBe(false)

    const on = await send('PUT', twoFactor, { code: codeFor(setup.key) }, here)
    expect(await on.json()).toEqual({ twoFactor: true })
    expect((await meNow(cookiesFrom(on))).twoFactor).toBe(true)
    expect((await me(elsewhere)).status).toBe(401)
  })

  it('can be started again: a setup nobody finished is thrown away', async () => {
    const ada = await makePerson()
    const cookies = await signedIn(ada)
    const first = (await (await send('POST', twoFactor, { currentPassword: ada.password }, cookies)).json()) as { key: string }
    const second = (await (await send('POST', twoFactor, { currentPassword: ada.password }, cookies)).json()) as { key: string }
    expect(second.key).not.toBe(first.key)
    expect((await send('PUT', twoFactor, { code: codeFor(second.key) }, cookies)).status).toBe(200)
    const { rows } = await owner.query('select count(*)::int as n from auth.mfa_factors where user_id = $1', [ada.id])
    expect(rows[0]?.n).toBe(1)
  })

  it('makes a password alone open nothing', async () => {
    const ada = await makePerson()
    const { key, cookies: strong } = await turnOn(ada, await signedIn(ada))
    const response = await post('/api/auth/sign-in', { email: ada.email, password: ada.password })
    expect(await response.json()).toEqual({ signedIn: false, codeNeeded: true })
    const half = cookiesFrom(response)

    expect((await me(half)).status).toBe(401)
    expect((await patchMe({ handle: `half${Math.floor(Math.random() * 1e9)}` }, half)).status).toBe(401)
    expect((await patchMe({ password: newPasswordFor(), currentPassword: ada.password }, half)).status).toBe(401)
    expect((await send('DELETE', twoFactor, { code: codeFor(key) }, half)).status).toBe(401)
    // Nor does refreshing it: the new token still owes the code.
    expect((await me(`${refreshCookie}=${cookieValue(half, refreshCookie)}`)).status).toBe(401)
    // The database says the same, whatever the API believes.
    const token = JSON.parse(Buffer.from(cookieValue(half, accessCookie).split('.')[1]!, 'base64url').toString()) as { session_id: string }
    const real = createAuth({ url: local.apiUrl, secretKey: local.secretKey }).forVisitor(null)
    const fooled = buildApp(routes, { allowedOrigins: new Set([origin]) }, {
      auth: {
        forVisitor: () => ({
          ...real,
          verify: async () => ({ session: { userId: ada.id, sessionId: token.session_id }, twoFactor: { on: null, unfinished: [], codeGiven: true } }),
        }),
      },
      db,
    })
    expect((await fooled.request('/api/me', { headers: { Cookie: `${accessCookie}=anything` } })).status).toBe(401)
    // The session that gave its code goes on working.
    expect((await me(strong)).status).toBe(200)
  })

  it('signs in with the code after the password', async () => {
    const ada = await makePerson()
    const { key } = await turnOn(ada, await signedIn(ada))
    const half = cookiesFrom(await post('/api/auth/sign-in', { email: ada.email, password: ada.password }))
    const wrong = await post('/api/auth/code', { code: wrongFor(key) }, half)
    expect(wrong.status).toBe(400)
    const right = await post('/api/auth/code', { code: codeFor(key) }, half)
    expect(await right.json()).toEqual({ signedIn: true })
    const cookies = cookiesFrom(right)
    expect((await meNow(cookies)).twoFactor).toBe(true)
    // And stays signed in past the access token's hour, without another code.
    expect((await me(`${refreshCookie}=${cookieValue(cookies, refreshCookie)}`)).status).toBe(200)
  })

  it('stops trying codes after twenty in a day, even the right one', async () => {
    const ada = await makePerson()
    const { key } = await turnOn(ada, await signedIn(ada))
    await owner.query(`update public.rate_limits set n = 20 where user_id = $1 and action = 'code'`, [ada.id])
    const half = cookiesFrom(await post('/api/auth/sign-in', { email: ada.email, password: ada.password }))
    const refused = await post('/api/auth/code', { code: codeFor(key) }, half)
    expect(refused.status).toBe(429)
    expect((await me(half)).status).toBe(401)
  })

  it('asks for the code before a reset link can set a new password', async () => {
    const ada = await makePerson()
    const { key } = await turnOn(ada, await signedIn(ada))
    expect((await post('/api/auth/reset', { email: ada.email })).status).toBe(200)
    const confirmed = await post('/api/auth/confirm', await linkIn(ada.email))
    expect(await confirmed.json()).toEqual({ signedIn: false, codeNeeded: true })
    const half = cookiesFrom(confirmed)
    const password = newPasswordFor()
    expect((await patchMe({ password }, half)).status).toBe(401)
    const cookies = cookiesFrom(await post('/api/auth/code', { code: codeFor(key) }, half))
    expect((await patchMe({ password }, cookies)).status).toBe(200)
    expect((await post('/api/auth/sign-in', { email: ada.email, password })).status).toBe(200)
    expect((await post('/api/auth/sign-in', { email: ada.email, password: ada.password })).status).toBe(400)
  })

  it('still lets the password be changed while signed in', async () => {
    const ada = await makePerson()
    const { cookies } = await turnOn(ada, await signedIn(ada))
    expect((await patchMe({ password: newPasswordFor(), currentPassword: ada.password }, cookies)).status).toBe(200)
    expect((await me(cookies)).status).toBe(200)
  })

  it('is turned off with a code, and the person stays signed in', async () => {
    const ada = await makePerson()
    const { key, cookies } = await turnOn(ada, await signedIn(ada))
    expect((await send('DELETE', twoFactor, { code: wrongFor(key) }, cookies)).status).toBe(400)
    const off = await send('DELETE', twoFactor, { code: codeFor(key) }, cookies)
    expect(await off.json()).toEqual({ twoFactor: false })
    expect((await meNow(cookiesFrom(off))).twoFactor).toBe(false)
    const again = await post('/api/auth/sign-in', { email: ada.email, password: ada.password })
    expect(await again.json()).toEqual({ signedIn: true })
  })

  it('makes a founder\'s role work for twelve hours after each code', async () => {
    const ada = await makePerson()
    const { key, cookies: before } = await turnOn(ada, await signedIn(ada))
    const { handle } = await meNow(before)
    await owner.query(`select ops.set_role($1, 'founder', 'A test.', 'sahor')`, [handle])
    // Given the role, they sign in again.
    expect((await me(before)).status).toBe(401)
    const cookies = await signedInWithCode(ada, key)
    expect(await meNow(cookies)).toMatchObject({ role: 'founder', roleReady: true })
    expect((await send('DELETE', twoFactor, { code: codeFor(key) }, cookies)).status).toBe(403)

    // As if the code had been given thirteen hours ago.
    await owner.query(
      `update auth.mfa_amr_claims set updated_at = now() - interval '13 hours'
       where authentication_method = 'totp' and session_id in (select id from auth.sessions where user_id = $1)`,
      [ada.id],
    )
    expect(await meNow(cookies)).toMatchObject({ role: 'founder', roleReady: false })
    // Refreshing the session doesn't count as a code; giving one does.
    const refreshed = await me(`${refreshCookie}=${cookieValue(cookies, refreshCookie)}`)
    expect(((await refreshed.json()) as { roleReady: boolean }).roleReady).toBe(false)
    const again = await post('/api/auth/code', { code: codeFor(key) }, cookiesFrom(refreshed))
    expect(await meNow(cookiesFrom(again))).toMatchObject({ role: 'founder', roleReady: true })
    await owner.query(`update public.users set role = 'curator', role_since = null where id = $1`, [ada.id])
  })

  it('doesn\'t give the role to whoever adds a new app after a lost phone', async () => {
    const ada = await makePerson()
    const { cookies: before } = await turnOn(ada, await signedIn(ada))
    const { handle } = await meNow(before)
    await owner.query(`select ops.set_role($1, 'moderator', 'A test.', 'sahor')`, [handle])
    await owner.query(`select ops.turn_off_two_factor($1, 'Lost their phone: a test.', 'sahor')`, [handle])
    // Someone with the password signs in, and adds an app of their own.
    const { cookies } = await turnOn(ada, await signedIn(ada))
    expect(await meNow(cookies)).toMatchObject({ role: 'moderator', twoFactor: true, roleReady: false })
  })
})

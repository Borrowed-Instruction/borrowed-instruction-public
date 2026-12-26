import { describe, expect, it } from 'vitest'
import { createAuth } from '../../src/server/auth/supabase-auth.js'
import { visitorAddress } from '../../src/server/visitor.js'

describe('the visitor\'s address', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['2001:db8::1', '2001:db8::1'],
    [' 203.0.113.7 ', '203.0.113.7'],
    ['203.0.113.7, 10.0.0.1', null],
    ['not-an-address', null],
    ['', null],
  ])('reads %j as %j', (header, expected) => {
    expect(visitorAddress(new Headers(header === '' ? {} : { 'X-Real-IP': header }))).toBe(expected)
  })
})

describe('calls to Supabase Auth', () => {
  // A stand-in for the network that records what the API sends, and says no.
  function recording() {
    const sent: Headers[] = []
    const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(new Headers(init?.headers))
      return new Response(JSON.stringify({ code: 'invalid_credentials', msg: 'no' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as typeof globalThis.fetch
    return { sent, fetch }
  }
  // Built from parts, so it doesn't look like a real key to the secret scan.
  const secretKey = ['sb', 'secret', 'example_only_value'].join('_')

  it('use the secret key, and pass on the visitor\'s address', async () => {
    const { sent, fetch } = recording()
    const auth = createAuth({ url: 'https://example.supabase.co', secretKey, fetch }).forVisitor('203.0.113.7')
    expect(await auth.signInWithPassword('ada@example.test', 'wrong')).toBeNull()
    expect(sent[0]?.get('apikey')).toBe(secretKey)
    expect(sent[0]?.get('sb-forwarded-for')).toBe('203.0.113.7')
  })

  it('send no address when there isn\'t one', async () => {
    const { sent, fetch } = recording()
    const auth = createAuth({ url: 'https://example.supabase.co', secretKey, fetch }).forVisitor(null)
    await auth.signInWithPassword('ada@example.test', 'wrong')
    expect(sent[0]?.has('sb-forwarded-for')).toBe(false)
  })

  it('keep each visitor\'s address to their own calls', async () => {
    const { sent, fetch } = recording()
    const service = createAuth({ url: 'https://example.supabase.co', secretKey, fetch })
    await service.forVisitor('203.0.113.7').signInWithPassword('ada@example.test', 'wrong')
    await service.forVisitor('198.51.100.9').signInWithPassword('bea@example.test', 'wrong')
    expect(sent.map((headers) => headers.get('sb-forwarded-for'))).toEqual(['203.0.113.7', '198.51.100.9'])
  })
})

describe('setting a password (PUT /user, made by hand)', () => {
  const secretKey = ['sb', 'secret', 'example_only_value'].join('_')
  type Sent = { url: string; init: RequestInit | undefined }

  function answering(status: number, body: unknown) {
    const sent: Sent[] = []
    const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), init })
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    }) as typeof globalThis.fetch
    return { sent, auth: createAuth({ url: 'https://example.supabase.co', secretKey, fetch }).forVisitor('203.0.113.7') }
  }

  it('goes to Auth\'s own address as the person, with the secret key, the visitor\'s address, no redirects and a time limit', async () => {
    const { sent, auth } = answering(200, { id: 'x' })
    expect(await auth.setPassword('the-access-token', 'a long new password')).toBe('set')
    expect(sent).toHaveLength(1)
    const { url, init } = sent[0]!
    expect(url).toBe('https://example.supabase.co/auth/v1/user')
    expect(init?.method).toBe('PUT')
    expect(init?.redirect).toBe('error')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer the-access-token')
    expect(headers.get('apikey')).toBe(secretKey)
    expect(headers.get('sb-forwarded-for')).toBe('203.0.113.7')
    expect(JSON.parse(String(init?.body))).toEqual({ password: 'a long new password' })
  })

  it.each([
    [422, { code: 'same_password', message: 'no' }, 'same'],
    [422, { code: 'weak_password', message: 'no' }, 'weak'],
    [400, { code: 'validation_failed', message: 'too long' }, 'weak'],
    [422, { error_code: 'weak_password', msg: 'older answer shape' }, 'weak'],
    [401, { code: 'bad_jwt', message: 'no' }, 'refused'],
    [403, { code: 'session_not_found', message: 'no' }, 'refused'],
    [400, 'not json', 'refused'],
    [400, { code: 'x'.repeat(20_000) }, 'refused'],
  ] as const)('reads %i %j as %s', async (status, body, expected) => {
    const { auth } = answering(status, body)
    expect(await auth.setPassword('token', 'a long new password')).toBe(expected)
  })

  it('says "too many tries" for 429, and throws for Auth failing', async () => {
    await expect(answering(429, { code: 'over_request_rate_limit' }).auth.setPassword('t', 'a long new password')).rejects.toThrow(
      'Too many tries',
    )
    await expect(answering(500, { code: 'unexpected_failure' }).auth.setPassword('t', 'a long new password')).rejects.toThrow(
      'answered 500',
    )
  })
})

describe('asking for a reset email', () => {
  const secretKey = ['sb', 'secret', 'example_only_value'].join('_')
  const auth = (status: number) =>
    createAuth({
      url: 'https://example.supabase.co',
      secretKey,
      fetch: (async () =>
        new Response(JSON.stringify({ code: 'x', message: 'x' }), { status, headers: { 'Content-Type': 'application/json' } })) as typeof fetch,
    }).forVisitor(null)

  it('keeps Auth\'s refusals quiet, such as asking twice in a minute', async () => {
    await expect(auth(429).requestPasswordReset('ada@example.test')).resolves.toBeUndefined()
    await expect(auth(422).requestPasswordReset('ada@example.test')).resolves.toBeUndefined()
  })

  it('throws when Auth fails, for the logs', async () => {
    await expect(auth(500).requestPasswordReset('ada@example.test')).rejects.toThrow()
  })
})

describe('codes from an authenticator app (made by hand, as the person)', () => {
  const secretKey = ['sb', 'secret', 'example_only_value'].join('_')
  const user = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b'
  const session = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d'
  const factor = '2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f'
  const challenge = '3d4e5f6a-7b8c-4d9e-8f0a-2b3c4d5e6f7a'
  const tokenFor = (claims: Record<string, unknown>) =>
    ['x', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'x'].join('.')
  const factorOn = { id: factor, factor_type: 'totp', status: 'verified', created_at: '2026-12-26T00:00:00Z' }

  /** Auth, answering each call in turn, and recording what it was sent. */
  type Answer = readonly [status: number, body: unknown]
  function answering(...answers: Answer[]) {
    const sent: { method: string; path: string; body: unknown; headers: Headers; redirect: string | undefined }[] = []
    const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({
        method: init?.method ?? 'GET',
        path: String(url).replace('https://example.supabase.co/auth/v1', ''),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: new Headers(init?.headers),
        redirect: init?.redirect,
      })
      const [status, body] = answers[sent.length - 1] ?? [500, {}]
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    }) as typeof globalThis.fetch
    return { sent, auth: createAuth({ url: 'https://example.supabase.co', secretKey, fetch }).forVisitor('203.0.113.7') }
  }

  const strongSession = {
    access_token: tokenFor({ sub: user, session_id: session, aal: 'aal2' }),
    refresh_token: 'refresh-2',
    expires_in: 3600,
    user: { id: user, factors: [factorOn] },
  }

  it('asks for a challenge, then gives the code, as the person', async () => {
    const { sent, auth } = answering([200, { id: challenge, type: 'totp', expires_at: 1 }], [200, strongSession])
    const answer = await auth.giveCode('the-access-token', factor, '123456')
    expect(answer).toEqual({
      tokens: { accessToken: strongSession.access_token, refreshToken: 'refresh-2', expiresIn: 3600 },
      session: { userId: user, sessionId: session },
      twoFactor: { on: factor, unfinished: [], codeGiven: true },
    })
    expect(sent.map(({ method, path, body }) => [method, path, body])).toEqual([
      ['POST', `/factors/${factor}/challenge`, {}],
      ['POST', `/factors/${factor}/verify`, { challenge_id: challenge, code: '123456' }],
    ])
    for (const { headers, redirect } of sent) {
      expect(headers.get('authorization')).toBe('Bearer the-access-token')
      expect(headers.get('apikey')).toBe(secretKey)
      expect(headers.get('sb-forwarded-for')).toBe('203.0.113.7')
      expect(redirect).toBe('error')
    }
  })

  it('tells a wrong code from a session that no longer works, and from Auth failing', async () => {
    const asked: Answer = [200, { id: challenge }]
    const giving = (...answers: Answer[]) => answering(...answers).auth.giveCode('t', factor, '123456')
    expect(await giving(asked, [422, { code: 'mfa_verification_failed' }])).toBe('wrong')
    expect(await giving(asked, [422, { code: 'mfa_challenge_expired' }])).toBe('wrong')
    expect(await giving(asked, [403, { code: 'session_not_found' }])).toBe('refused')
    expect(await giving([404, { code: 'mfa_factor_not_found' }])).toBe('refused')
    await expect(giving(asked, [429, {}])).rejects.toThrow('Too many tries')
    await expect(giving([500, {}])).rejects.toThrow('Supabase Auth answered 500')
    await expect(giving(asked, [200, { ...strongSession, user: { id: session } }])).rejects.toThrow('doesn\'t match its own token')
  })

  it('puts nothing but an id of Auth\'s in an address', async () => {
    const { sent, auth } = answering()
    expect(await auth.giveCode('t', '../admin/users', '123456')).toBe('refused')
    expect(await auth.removeAuthenticator('t', `${factor}/../x`)).toBe(false)
    expect(sent).toEqual([])
  })

  it('begins an app under BI\'s name, and passes on the key and the code\'s squares, never Auth\'s picture', async () => {
    const key = 'A'.repeat(32)
    const { sent, auth } = answering([200, { id: factor, type: 'totp', totp: { qr_code: '<svg><rect/></svg>', secret: key, uri: 'otpauth://x' } }])
    expect(await auth.startAuthenticator('t')).toEqual({ key, qr: null })
    expect(sent[0]?.body).toEqual({ factor_type: 'totp', issuer: 'Borrowed Instruction' })
  })

  it('reads from each answer whether an app is on, and whether the session gave a code', async () => {
    const seen = async (aal: string, factors: unknown) => {
      const token = tokenFor({ sub: user, session_id: session, aal })
      return (await answering([200, { id: user, factors }]).auth.verify(token))?.twoFactor
    }
    expect(await seen('aal1', undefined)).toEqual({ on: null, unfinished: [], codeGiven: false })
    expect(await seen('aal1', [factorOn])).toEqual({ on: factor, unfinished: [], codeGiven: false })
    expect(await seen('aal2', [factorOn])).toEqual({ on: factor, unfinished: [], codeGiven: true })
    expect(await seen('aal1', [{ ...factorOn, status: 'unverified' }])).toEqual({ on: null, unfinished: [factor], codeGiven: false })
  })
})

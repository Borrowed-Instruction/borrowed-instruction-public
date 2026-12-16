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

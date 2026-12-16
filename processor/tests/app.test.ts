import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { webFileHeaders, webWidths, type InspectAnswer, type MakeAnswer } from '../src/contract.js'
import { sha256 } from '../src/image.js'
import { loadSettings } from '../src/settings.js'
import { account, animation, fileKey, limits, links, picture } from './pictures.js'

const secret = 'c'.repeat(64)
const settings = loadSettings({ STAGING_SECRET: secret, R2_ACCOUNT_ID: account })

/** A stand-in for R2: files by path, and every request it was sent. */
function fakeR2(files: Record<string, Uint8Array> = {}) {
  const stored = new Map(Object.entries(files))
  const requests: Request[] = []
  const writes = new Map<string, { body: Uint8Array; headers: Headers }>()
  let failWrites = false
  const fetch = async (request: Request) => {
    requests.push(request)
    const path = new URL(request.url).pathname
    if (request.method === 'GET') {
      const file = stored.get(path)
      return file === undefined ? new Response('', { status: 404 }) : new Response(file)
    }
    if (failWrites) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })
    writes.set(path, { body: new Uint8Array(await request.arrayBuffer()), headers: request.headers })
    return new Response('')
  }
  return { fetch, requests, writes, stored, failWrites: () => (failWrites = true) }
}

const uploadPath = `/bi-staging-originals/tmp/${fileKey}/upload`

function app(r2 = fakeR2(), given = settings) {
  const logs: Record<string, unknown>[] = []
  return { call: createApp({ settings: given, fetch: r2.fetch, log: (entry) => logs.push({ ...entry }) }), logs }
}

const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://bi-processor.vercel.app${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

const makeBody = (bytes: Uint8Array, extension = 'jpg') => ({
  upload: links.upload(),
  limits,
  sha256: sha256(bytes),
  original: links.original(extension),
  web: webWidths.map((width) => ({ width, link: links.web(width) })),
})

describe('who may call', () => {
  it('answers only the three routes, and only to POST', async () => {
    const { call } = app()
    expect((await call(new Request('https://p.example/api/other', { method: 'POST' }))).status).toBe(404)
    expect((await call(new Request('https://p.example/'))).status).toBe(404)
    expect((await call(new Request('https://p.example/api/toString', { method: 'POST' }))).status).toBe(404)
    const get = await call(new Request('https://p.example/api/inspect'))
    expect(get.status).toBe(405)
    expect(get.headers.get('Allow')).toBe('POST')
  })

  it('answers 503 until it\'s set up', async () => {
    const { call } = app(fakeR2(), null)
    expect((await call(post('/api/wake', ''))).status).toBe(503)
  })

  it('refuses a caller without the secret', async () => {
    const { call, logs } = app()
    for (const headers of [{ Authorization: '' }, { Authorization: `Bearer ${'d'.repeat(64)}` }, { Authorization: secret }]) {
      expect((await call(post('/api/inspect', {}, headers))).status).toBe(401)
    }
    expect(logs.every((entry) => entry['status'] === 401)).toBe(true)
  })

  it('wakes, answering nothing and keeping nothing', async () => {
    const response = await app().call(post('/api/wake', ''))
    expect(response.status).toBe(204)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })
})

describe('what a call must look like', () => {
  it('refuses a body that isn\'t JSON, is too large, or has the wrong shape', async () => {
    const { call } = app()
    const bodies: [unknown, Record<string, string>?][] = [
      ['not json'],
      [{ upload: links.upload(), limits }, { 'Content-Type': 'text/plain' }],
      [`{"upload":"${'x'.repeat(40_000)}"}`],
      [{ upload: links.upload(), limits, extra: 1 }],
      [{ upload: links.upload(), limits: { ...limits, bytes: 0 } }],
      [{ upload: links.upload(), limits: { ...limits, pixels: 1.5 } }],
      [{ upload: links.upload(), limits: { ...limits, frames: 1_000_000 } }],
      [{ upload: links.original('jpg'), limits }],
      [{ upload: 'https://example.com/upload', limits }],
      [[1, 2]],
    ]
    for (const [body, headers] of bodies) {
      const response = await call(post('/api/inspect', body, headers))
      expect(response.status).toBe(400)
      expect(await response.json()).toHaveProperty('error')
    }
  })

  it('refuses make links that don\'t belong to one upload, or put the original in public', async () => {
    const bytes = await picture('image/jpeg', 100, 100)
    const { call } = app(fakeR2({ [uploadPath]: bytes }))
    const good = makeBody(bytes)
    const other = 'b'.repeat(32)
    const bad = [
      { ...good, original: links.original('jpg', other) },
      { ...good, web: [{ width: 320, link: links.web(320, other) }] },
      { ...good, web: [{ width: 640, link: links.web(320) }] },
      { ...good, web: [{ width: 320, link: links.web(320) }, { width: 320, link: links.web(320) }] },
      { ...good, web: [{ width: 320, link: links.web(320) }, { width: 640, link: links.web(640, fileKey, 2) }] },
      { ...good, web: [{ width: 320, link: links.web(320).replace('bi-staging-web', 'bi-staging-originals') }] },
      { ...good, original: links.original('jpg').replace('bi-staging-originals', 'bi-staging-web') },
      { ...good, web: [] },
      { ...good, sha256: 'nope' },
      { ...good, web: [{ width: 500, link: links.web(500) }] },
      { ...good, web: [...good.web, { width: 320, link: links.web(320) }] },
    ]
    for (const body of bad) expect((await call(post('/api/make', body))).status).toBe(400)
  })
})

describe('inspect', () => {
  it('answers the facts and the hashes, and writes nothing', async () => {
    const bytes = await picture('image/jpeg', 640, 480, 4)
    const r2 = fakeR2({ [uploadPath]: bytes })
    const { call, logs } = app(r2)
    const response = await call(post('/api/inspect', { upload: links.upload(), limits }))
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const answer = (await response.json()) as Extract<InspectAnswer, { ok: true }>
    expect(answer).toMatchObject({ ok: true, type: 'image/jpeg', width: 640, height: 480, frames: 1, bytes: bytes.length, sha256: sha256(bytes) })
    expect(answer.phash).toMatch(/^[0-9a-f]{16}$/)
    expect(answer.pdq).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.keys(answer.ms)).toEqual(['read', 'check', 'hash'])
    expect(r2.writes.size).toBe(0)
    expect(r2.requests.map((request) => request.method)).toEqual(['GET'])
    // The logs never carry a link or the file's key.
    expect(JSON.stringify(logs)).not.toContain(fileKey)
    expect(JSON.stringify(logs)).not.toContain('X-Amz')
  })

  it('refuses, with a reason, a file that isn\'t a picture BI takes', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
    const response = await app(fakeR2({ [uploadPath]: svg })).call(post('/api/inspect', { upload: links.upload(), limits }))
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ ok: false, refused: 'type' })
  })

  it('answers missing when nothing was uploaded', async () => {
    const response = await app().call(post('/api/inspect', { upload: links.upload(), limits }))
    expect(await response.json()).toEqual({ ok: false, refused: 'missing' })
  })

  it('refuses a file over the limits given', async () => {
    const bytes = await picture('image/png', 300, 200)
    const { call } = app(fakeR2({ [uploadPath]: bytes }))
    const answers = await Promise.all([
      call(post('/api/inspect', { upload: links.upload(), limits: { ...limits, bytes: 100 } })).then((r) => r.json()),
      call(post('/api/inspect', { upload: links.upload(), limits: { ...limits, pixels: 1_000 } })).then((r) => r.json()),
    ])
    expect(answers).toEqual([
      { ok: false, refused: 'bytes' },
      { ok: false, refused: 'pixels' },
    ])
  })

  it('answers 502 when R2 can\'t be reached', async () => {
    const unreachable = createApp({ settings, fetch: async () => Promise.reject(new TypeError('fetch failed')), log: () => {} })
    const response = await unreachable(post('/api/inspect', { upload: links.upload(), limits }))
    expect(response.status).toBe(502)
    expect(JSON.stringify(await response.json())).not.toContain('fetch failed')
  })
})

describe('make', () => {
  it('writes the original and each web size, with the headers the links were signed for', async () => {
    const bytes = await picture('image/jpeg', 1500, 1000, 8)
    const r2 = fakeR2({ [uploadPath]: bytes })
    const response = await app(r2).call(post('/api/make', makeBody(bytes)))
    expect(response.status).toBe(200)
    const answer = (await response.json()) as Extract<MakeAnswer, { ok: true }>
    expect(answer).toMatchObject({ ok: true, type: 'image/jpeg', width: 1500, height: 1000, frames: 1 })
    expect(answer.tone).toMatch(/^#[0-9a-f]{6}$/)
    expect(answer.hue).toBeGreaterThanOrEqual(0)
    expect(answer.hue).toBeLessThanOrEqual(359)
    expect(answer.web.map((size) => size.madeWidth)).toEqual([320, 640, 1280, 1500])

    const original = r2.writes.get(`/bi-staging-originals/f/${fileKey}/original.jpg`)
    expect(original?.headers.get('Content-Type')).toBe('image/jpeg')
    expect(original?.body.length).toBe(answer.bytes)
    for (const width of webWidths) {
      const web = r2.writes.get(`/bi-staging-web/w1/${fileKey}/${width}.webp`)
      expect(web?.headers.get('Content-Type')).toBe(webFileHeaders['Content-Type'])
      expect(web?.headers.get('Cache-Control')).toBe(webFileHeaders['Cache-Control'])
      expect((await sharp(web!.body).metadata()).format).toBe('webp')
    }
    expect(r2.writes.size).toBe(5)
  })

  it('writes nothing if the upload has changed since it was inspected', async () => {
    const inspected = await picture('image/jpeg', 300, 200, 1)
    const swapped = await picture('image/jpeg', 300, 200, 2)
    const r2 = fakeR2({ [uploadPath]: swapped })
    const response = await app(r2).call(post('/api/make', makeBody(inspected)))
    expect(response.status).toBe(422)
    expect(await response.json()).toEqual({ ok: false, refused: 'changed' })
    expect(r2.writes.size).toBe(0)
  })

  it('writes nothing if the original\'s link was signed for another type, the API\'s mistake', async () => {
    const bytes = await picture('image/png', 300, 200)
    const r2 = fakeR2({ [uploadPath]: bytes })
    const response = await app(r2).call(post('/api/make', makeBody(bytes, 'jpg')))
    expect(response.status).toBe(400)
    expect(r2.writes.size).toBe(0)
  })

  it('writes nothing once its time is nearly up', async () => {
    const bytes = await picture('image/jpeg', 300, 200)
    const r2 = fakeR2({ [uploadPath]: bytes })
    // Each look at the clock is 50 seconds later: past the deadline before writing.
    let clock = 0
    const slow = createApp({ settings, fetch: r2.fetch, log: () => {}, now: () => (clock += 50_000) })
    const response = await slow(post('/api/make', makeBody(bytes)))
    expect(response.status).toBe(503)
    expect(r2.writes.size).toBe(0)
  })

  it('keeps an animation animated', async () => {
    const bytes = await animation(300, 200, 4)
    const r2 = fakeR2({ [uploadPath]: bytes })
    const response = await app(r2).call(post('/api/make', { ...makeBody(bytes, 'webp'), web: [{ width: 320, link: links.web(320) }] }))
    expect(await response.json()).toMatchObject({ ok: true, type: 'image/webp', frames: 4, web: [{ width: 320, madeWidth: 300 }] })
    const web = await sharp(r2.writes.get(`/bi-staging-web/w1/${fileKey}/320.webp`)!.body, { animated: true }).metadata()
    expect(web.pages).toBe(4)
  })

  it('answers 502 when R2 won\'t store a file, once every write has finished', async () => {
    const bytes = await picture('image/jpeg', 300, 200)
    const r2 = fakeR2({ [uploadPath]: bytes })
    r2.failWrites()
    expect((await app(r2).call(post('/api/make', makeBody(bytes)))).status).toBe(502)
    expect(r2.requests.filter((request) => request.method === 'PUT')).toHaveLength(5)
  })
})

// The upload routes, against the local Supabase: the API built as api/index.ts builds it, with
// stand-ins for Supabase Auth's token check (the database still checks the session itself), for
// signing links, and for the picture processor. Work after the answer is collected and awaited.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../src/server/app.js'
import type { AuthService } from '../../src/server/auth/supabase-auth.js'
import { accessCookie } from '../../src/server/auth/cookies.js'
import { createDatabase, type Database } from '../../src/server/db/database.js'
import { ProcessorFailed, type Inspected, type Made, type ProcessorClient, type Refused } from '../../src/server/processor.js'
import { routes } from '../../src/server/routes/index.js'
import type { UploadLinks } from '../../src/server/storage/storage.js'
import {
  noLabelsMessage,
  typeRefusedMessage,
  uploadLabelsMax,
  uploadMaxBytes,
  type CheckUploadAnswer,
  type CompleteUploadAnswer,
  type StartUploadAnswer,
  type UploadStatusAnswer,
} from '../../src/shared/uploads.js'
import { addPerson, closeBiAppLogin, connectAsOwner, openBiAppLogin, removePeople, removePictures, type TestPerson } from './helpers.js'

const origin = 'http://localhost:5173'

let owner: pg.Client
let db: Database
const people: TestPerson[] = []
const pictures = new Set<string>()
const tokens = new Map<string, TestPerson>()

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 4 })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  const ids = [...pictures]
  await owner.query('delete from public.image_labels where image_id = any($1::bigint[])', [ids])
  await removePictures(owner, ids)
  await owner.query('delete from public.upload_events where user_id = any($1::uuid[])', [people.map((p) => p.userId)])
  await removePeople(owner, people)
  // What these tests queued counts as dealt with, for the files that run after this one.
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

/** A signed-in person, and the cookie that says so. */
async function curator(): Promise<{ person: TestPerson; cookie: string }> {
  const person = await addPerson(owner)
  people.push(person)
  const token = randomBytes(16).toString('hex')
  tokens.set(token, person)
  return { person, cookie: `${accessCookie}=${token}` }
}

// Supabase Auth's token check, standing in: it knows the tokens above. The database still checks the
// session exists, from Supabase Auth's own table.
const auth: AuthService = {
  forVisitor: () => ({
    signInWithPassword: async () => null,
    verifyEmailLink: async () => null,
    refresh: async () => null,
    verify: async (token) => {
      const person = tokens.get(token)
      return person === undefined ? null : { userId: person.userId, sessionId: person.sessionId }
    },
    signOut: async () => undefined,
    requestPasswordReset: async () => undefined,
    isPassword: async () => false,
    setPassword: async () => 'refused',
  }),
}

// Signing links, standing in: plain addresses that say what each was for.
const links: UploadLinks = {
  browserUpload: async (key, type, bytes) => ({
    url: `https://r2.test/put/tmp/${key}?type=${type}&bytes=${bytes}`,
    expiresAt: new Date('2026-11-20T12:10:00Z'),
  }),
  processorRead: async (key) => `https://r2.test/get/tmp/${key}`,
  processorOriginal: async (key, extension) => `https://r2.test/put/f/${key}/original.${extension}`,
  processorWeb: async (key, version, width) => `https://r2.test/put/w${version}/${key}/${width}.webp`,
}

type Answer<T> = T | Refused | Error

/** The picture processor, standing in: answers what each test scripts, and keeps what it was asked. */
function processor(
  script: { inspect?: Answer<Inspected>; make?: Answer<Made>[]; holdMakeUntil?: Promise<void>; beforeMake?: () => void } = {},
) {
  const calls: string[] = []
  const makes = [...(script.make ?? [])]
  const client: ProcessorClient = {
    wake: async () => {
      calls.push('wake')
    },
    inspect: async () => {
      calls.push('inspect')
      const answer = script.inspect ?? inspected()
      if (answer instanceof Error) throw answer
      return answer
    },
    make: async () => {
      calls.push('make')
      await script.holdMakeUntil
      script.beforeMake?.()
      const answer = makes.shift() ?? made()
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  return { client, calls }
}

const hex = (bytes: number) => randomBytes(bytes).toString('hex')

function inspected(changes: Partial<Inspected> = {}): Inspected {
  return {
    ok: true,
    type: 'image/jpeg',
    width: 1200,
    height: 800,
    frames: 1,
    bytes: 300_000,
    sha256: hex(32),
    phash: hex(8),
    pdq: hex(32),
    pdqQuality: 100,
    ms: { read: 10, check: 1, hash: 20 },
    ...changes,
  }
}

function made(changes: Partial<Made> = {}): Made {
  return {
    ok: true,
    type: 'image/jpeg',
    width: 1200,
    height: 800,
    frames: 1,
    bytes: 280_000,
    web: [320, 640, 1280, 2048].map((width) => ({ width, madeWidth: Math.min(width, 1200), bytes: 10_000 })),
    tone: '#8a86b8',
    hue: 245,
    ms: { read: 10, original: 50, tone: 1, write: 30 },
    ...changes,
  }
}

/** The API, with the processor scripted. Work after the answer is kept, to be awaited. */
function api(processorClient: ProcessorClient, connected = true) {
  const background: Promise<unknown>[] = []
  const app = buildApp(
    routes,
    { allowedOrigins: new Set([origin]) },
    {
      auth,
      db,
      uploadLinks: connected ? links : null,
      processor: connected ? processorClient : null,
      background: (work) => {
        background.push(work)
      },
    },
  )
  const send = (method: string, path: string, cookie: string, body: unknown = {}) =>
    app.request(path, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    })
  const read = (path: string, cookie: string) => app.request(path, { headers: { Cookie: cookie } })
  return { send, read, settled: () => Promise.all(background.splice(0)) }
}

const caption = { title: 'A room', creator: null, year: '1972', location: null, unknown: ['creator', 'location'], link: null }

/** A label nobody else has, so no test opens a field. */
const label = () => `r${hex(3)}`

async function start(send: ReturnType<typeof api>['send'], cookie: string, type = 'image/jpeg', size = 300_000): Promise<StartUploadAnswer> {
  const response = await send('POST', '/api/uploads', cookie, { type, size })
  expect(response.status).toBe(200)
  const answer = (await response.json()) as StartUploadAnswer
  pictures.add(answer.id)
  return answer
}

async function statusOf(id: string): Promise<string | undefined> {
  const { rows } = await owner.query<{ status: string }>('select status from public.images where id = $1', [id])
  return rows[0]?.status
}

async function outcomeOf(id: string): Promise<string | undefined> {
  const { rows } = await owner.query<{ outcome: string }>('select outcome from public.upload_events where image_id = $1', [id])
  return rows[0]?.outcome
}

describe('starting an upload', () => {
  it('answers a signed link for the file, fixed to its type and size, and wakes the processor', async () => {
    const { cookie } = await curator()
    const { client, calls } = processor()
    const { send, settled } = api(client)
    const answer = await start(send, cookie, 'image/png')
    expect(answer).toMatchObject({ contentType: 'image/png', maxBytes: 26_214_400, expiresAt: '2026-11-20T12:10:00.000Z' })
    expect(answer.id).toMatch(/^[1-9][0-9]*$/)
    expect(answer.link).toMatch(/^https:\/\/r2\.test\/put\/tmp\/[0-9a-f]{32}\?type=image\/png&bytes=300000$/)
    await settled()
    expect(calls).toEqual(['wake'])
    expect(await statusOf(answer.id)).toBe('processing')
  })

  it('refuses GIF, AVIF, HEIC and anything else BI doesn\'t take, with Justin\'s message, before any draft is made', async () => {
    const { person, cookie } = await curator()
    const { send } = api(processor().client)
    for (const type of ['image/gif', 'image/avif', 'image/heic', 'image/svg+xml']) {
      const response = await send('POST', '/api/uploads', cookie, { type, size: 300_000 })
      expect(response.status).toBe(415)
      expect(((await response.json()) as { error: string }).error).toBe(typeRefusedMessage)
    }
    const { rows } = await owner.query('select 1 from public.upload_events where user_id = $1', [person.userId])
    expect(rows).toHaveLength(0)
  })

  it('refuses a file over the size limit before any draft is made', async () => {
    const { person, cookie } = await curator()
    const { send } = api(processor().client)
    const response = await send('POST', '/api/uploads', cookie, { type: 'image/jpeg', size: 26_214_401 })
    expect(response.status).toBe(413)
    expect(((await response.json()) as { error: string }).error).toBe('That file is larger than 25 MB.')
    const { rows } = await owner.query('select 1 from public.upload_events where user_id = $1', [person.userId])
    expect(rows).toHaveLength(0)
    expect((await send('POST', '/api/uploads', cookie, { type: 'image/jpeg' })).status).toBe(400)
  })

  it('is only for someone signed in, and answers 503 where uploads aren\'t set up', async () => {
    const { cookie } = await curator()
    expect((await api(processor().client).send('POST', '/api/uploads', '', { type: 'image/jpeg', size: 1 })).status).toBe(401)
    expect((await api(processor().client, false).send('POST', '/api/uploads', cookie, { type: 'image/jpeg', size: 1 })).status).toBe(503)
  })
})

describe('checking an upload', () => {
  it('ends the draft when the processor refuses the file, saying why', async () => {
    const { cookie } = await curator()
    const { send } = api(processor({ inspect: { ok: false, refused: 'bytes' } }).client)
    const { id } = await start(send, cookie)
    const response = await send('POST', `/api/uploads/${id}/check`, cookie)
    expect((await response.json()) as CheckUploadAnswer).toEqual({ verdict: 'refused', reason: 'bytes', message: 'That file is larger than 25 MB.' })
    expect(await outcomeOf(id)).toBe('failed')
    expect((await send('POST', `/api/uploads/${id}/check`, cookie)).status).toBe(404)
  })

  it('keeps the draft when the processor can\'t be reached, so the check can be tried again', async () => {
    const { cookie } = await curator()
    const { send } = api(processor({ inspect: new ProcessorFailed('The processor answered 502.') }).client)
    const { id } = await start(send, cookie)
    expect((await send('POST', `/api/uploads/${id}/check`, cookie)).status).toBe(503)
    expect(await statusOf(id)).toBe('processing')
  })

  it('makes the files after a passed check, and goes live once the caption comes too', async () => {
    const { cookie } = await curator()
    const { client, calls } = processor()
    const { send, settled } = api(client)
    const { id } = await start(send, cookie)
    expect((await (await send('POST', `/api/uploads/${id}/check`, cookie)).json()) as CheckUploadAnswer).toEqual({ verdict: 'ok' })
    await settled()
    expect(calls).toEqual(['wake', 'inspect', 'make'])
    expect(await statusOf(id)).toBe('processing')

    const given = label()
    const response = await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, labels: [given.toUpperCase(), given] })
    expect((await response.json()) as CompleteUploadAnswer).toEqual({ state: 'live', duplicateOf: null })
    expect(await statusOf(id)).toBe('live')
    const { rows } = await owner.query<{ text: string; raw_text: string; normaliser_version: number }>(
      `select l.text, il.raw_text, il.normaliser_version from public.image_labels il join public.labels l on l.id = il.label_id where il.image_id = $1`,
      [id],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.normaliser_version).toBe(3)
  })

  it('goes live when the files come second, without the person waiting', async () => {
    const { cookie } = await curator()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const { send, settled } = api(processor({ holdMakeUntil: held }).client)
    const { id } = await start(send, cookie)
    await send('POST', `/api/uploads/${id}/check`, cookie)
    // The caption is saved while the files are still being made.
    const response = await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, labels: [label()] })
    expect((await response.json()) as CompleteUploadAnswer).toEqual({ state: 'waiting', duplicateOf: null })
    release()
    await settled()
    expect(await statusOf(id)).toBe('live')
  })

  it('refuses a duplicate of a picture in the library, naming it', async () => {
    const { cookie } = await curator()
    const phash = hex(8)
    const first = api(processor({ inspect: inspected({ phash }) }).client)
    const one = await start(first.send, cookie)
    await first.send('POST', `/api/uploads/${one.id}/check`, cookie)
    await first.settled()
    await first.send('POST', `/api/uploads/${one.id}/complete`, cookie, { ...caption, labels: [label()] })
    expect(await statusOf(one.id)).toBe('live')

    const second = api(processor({ inspect: inspected({ phash }) }).client)
    const two = await start(second.send, cookie)
    const answer = (await (await second.send('POST', `/api/uploads/${two.id}/check`, cookie)).json()) as CheckUploadAnswer
    expect(answer).toMatchObject({ verdict: 'duplicate', duplicateOf: one.id })
    expect(await outcomeOf(two.id)).toBe('duplicate')
  })

  it('tries making the files once more, then ends the draft', async () => {
    const { cookie } = await curator()
    const failing = new ProcessorFailed('The processor answered 500.')
    const { client, calls } = processor({ make: [failing, failing] })
    const { send, settled } = api(client)
    const { id } = await start(send, cookie)
    await send('POST', `/api/uploads/${id}/check`, cookie)
    await settled()
    expect(calls.filter((call) => call === 'make')).toHaveLength(2)
    expect(await outcomeOf(id)).toBe('failed')
  })

  it('stops after three tries at checking a draft the processor fails on', async () => {
    const { cookie } = await curator()
    const { client, calls } = processor({ inspect: new ProcessorFailed('The processor answered 502.') })
    const { send } = api(client)
    const { id } = await start(send, cookie)
    for (let attempt = 1; attempt <= 3; attempt += 1) expect((await send('POST', `/api/uploads/${id}/check`, cookie)).status).toBe(503)
    const fourth = await send('POST', `/api/uploads/${id}/check`, cookie)
    expect(fourth.status).toBe(409)
    expect(((await fourth.json()) as { error: string }).error).toContain('couldn\'t be checked')
    expect(calls.filter((call) => call === 'inspect')).toHaveLength(3)
  })

  it('sends one draft to the processor at most three times, even when checks arrive at once', async () => {
    const { cookie } = await curator()
    const { client, calls } = processor()
    const { send, settled } = api(client)
    const { id } = await start(send, cookie)
    const answers = await Promise.all(Array.from({ length: 6 }, () => send('POST', `/api/uploads/${id}/check`, cookie)))
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409, 409, 409, 409])
    expect(calls.filter((call) => call === 'inspect').length).toBeLessThanOrEqual(3)
    await settled()
  })

  it('doesn\'t start a second try at making the files without time to finish it', async () => {
    const { cookie } = await curator()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    try {
      // The first try fails 70 seconds in, leaving 15 of the 85.
      const { client, calls } = processor({
        make: [new ProcessorFailed('The processor couldn\'t be reached: TimeoutError.')],
        beforeMake: () => vi.setSystemTime(Date.now() + 70_000),
      })
      const { send, settled } = api(client)
      const { id } = await start(send, cookie)
      await send('POST', `/api/uploads/${id}/check`, cookie)
      await settled()
      expect(calls.filter((call) => call === 'make')).toHaveLength(1)
      expect(await outcomeOf(id)).toBe('failed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends the draft when what was made isn\'t what was inspected, without trying again', async () => {
    const { cookie } = await curator()
    const { client, calls } = processor({ make: [made({ type: 'image/png' })] })
    const { send, settled } = api(client)
    const { id } = await start(send, cookie)
    await send('POST', `/api/uploads/${id}/check`, cookie)
    await settled()
    expect(calls.filter((call) => call === 'make')).toHaveLength(1)
    expect(await outcomeOf(id)).toBe('failed')
  })

  it('answers only about the caller\'s own draft, and only once', async () => {
    const ada = await curator()
    const bo = await curator()
    const { send, settled } = api(processor().client)
    const { id } = await start(send, ada.cookie)
    expect((await send('POST', `/api/uploads/${id}/check`, bo.cookie)).status).toBe(404)
    expect((await send('POST', `/api/uploads/${id}/check`, ada.cookie)).status).toBe(200)
    expect((await send('POST', `/api/uploads/${id}/check`, ada.cookie)).status).toBe(409)
    await settled()
  })
})

describe('completing and closing', () => {
  it('names a label that can\'t be saved, and a caption missing a field', async () => {
    const { cookie } = await curator()
    const { send, settled } = api(processor().client)
    const { id } = await start(send, cookie)
    await send('POST', `/api/uploads/${id}/check`, cookie)
    await settled()
    const slash = await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, labels: ['AC/DC'] })
    expect(slash.status).toBe(400)
    expect(((await slash.json()) as { error: string }).error).toContain('/')
    const long = await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, labels: [`${label()} on the floor`] })
    expect(long.status).toBe(400)
    expect(((await long.json()) as { error: string }).error).toBe('Labels should be only three words.')
    expect((await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, title: null, labels: [label()] })).status).toBe(400)
    expect(await statusOf(id)).toBe('processing')
  })

  it('asks for at least one label', async () => {
    const { cookie } = await curator()
    const { send, settled } = api(processor().client)
    const { id } = await start(send, cookie)
    await send('POST', `/api/uploads/${id}/check`, cookie)
    await settled()
    for (const labels of [[], ['   ']]) {
      const response = await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, labels })
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: string }).error).toBe(noLabelsMessage)
    }
    expect(await statusOf(id)).toBe('processing')
  })

  it('shows the panel the same limits as the database\'s settings', async () => {
    const setting = async (key: string) =>
      Number((await owner.query<{ value: unknown }>('select value from public.settings where key = $1', [key])).rows[0]?.value)
    expect(await setting('upload_labels_max')).toBe(uploadLabelsMax)
    expect(await setting('upload_max_bytes')).toBe(uploadMaxBytes)
  })

  it('passes on the database\'s own message for people', async () => {
    const { cookie } = await curator()
    const { send, settled } = api(processor().client)
    const { id } = await start(send, cookie)
    await send('POST', `/api/uploads/${id}/check`, cookie)
    await settled()
    const labels = Array.from({ length: 7 }, () => label())
    const response = await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, labels })
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toBe('Give at most 6 labels.')
  })

  it('says a link isn\'t a web address before anything is saved', async () => {
    const { cookie } = await curator()
    const { send, settled } = api(processor().client)
    const { id } = await start(send, cookie)
    await send('POST', `/api/uploads/${id}/check`, cookie)
    await settled()
    for (const link of ['ftp://example.com/x', 'my holiday photos']) {
      const response = await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, link, labels: [label()] })
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: string }).error).toBe('Give a web address, such as https://example.com.')
    }
  })

  it('closes the caller\'s draft, answering the same whether or not there was one', async () => {
    const { cookie } = await curator()
    const { send } = api(processor().client)
    const { id } = await start(send, cookie)
    expect(await (await send('DELETE', `/api/uploads/${id}`, cookie)).json()).toEqual({ closed: true })
    expect(await outcomeOf(id)).toBe('abandoned')
    expect(await (await send('DELETE', `/api/uploads/${id}`, cookie)).json()).toEqual({ closed: true })
  })
})

describe('following an upload', () => {
  const statusAt = async (read: ReturnType<typeof api>['read'], id: string, cookie: string) => {
    const response = await read(`/api/uploads/${id}`, cookie)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    return ((await response.json()) as UploadStatusAnswer).state
  }

  it('answers waiting while the files are made, then live', async () => {
    const { cookie } = await curator()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const { send, read, settled } = api(processor({ holdMakeUntil: held }).client)
    const { id } = await start(send, cookie)
    expect(await statusAt(read, id, cookie)).toBe('waiting')
    await send('POST', `/api/uploads/${id}/check`, cookie)
    await send('POST', `/api/uploads/${id}/complete`, cookie, { ...caption, labels: [label()] })
    expect(await statusAt(read, id, cookie)).toBe('waiting')
    release()
    await settled()
    expect(await statusAt(read, id, cookie)).toBe('live')
  })

  it('answers gone once the files fail, or the draft is closed', async () => {
    const { cookie } = await curator()
    const failing = new ProcessorFailed('The processor answered 500.')
    const { send, read, settled } = api(processor({ make: [failing, failing] }).client)
    const failed = await start(send, cookie)
    await send('POST', `/api/uploads/${failed.id}/check`, cookie)
    await settled()
    expect(await statusAt(read, failed.id, cookie)).toBe('gone')

    const closed = await start(send, cookie)
    await send('DELETE', `/api/uploads/${closed.id}`, cookie)
    expect(await statusAt(read, closed.id, cookie)).toBe('gone')
  })

  it('answers only about the caller\'s own upload, and only to someone signed in', async () => {
    const ada = await curator()
    const bo = await curator()
    const { send, read, settled } = api(processor().client)
    const { id } = await start(send, ada.cookie)
    await send('POST', `/api/uploads/${id}/check`, ada.cookie)
    await settled()
    await send('POST', `/api/uploads/${id}/complete`, ada.cookie, { ...caption, labels: [label()] })
    expect(await statusAt(read, id, ada.cookie)).toBe('live')
    // Bo can see the picture in the library, but this isn't his upload.
    expect(await statusAt(read, id, bo.cookie)).toBe('gone')
    expect((await read(`/api/uploads/${id}`, '')).status).toBe(401)
    expect((await read('/api/uploads/not-an-id', ada.cookie)).status).toBe(404)
  })
})

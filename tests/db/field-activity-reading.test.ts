// My field, Activity and Reading Mode's routes (pull request 22), against the local Supabase: the API
// built as api/index.ts builds it, with a stand-in for Supabase Auth's token check (the database still
// checks the session itself). Each route is for someone signed in and never cached; what it shows and
// does is what the database lets that person see and do.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/server/app.js'
import { accessCookie } from '../../src/server/auth/cookies.js'
import type { AuthService } from '../../src/server/auth/supabase-auth.js'
import { createDatabase, type Database } from '../../src/server/db/database.js'
import { routes } from '../../src/server/routes/index.js'
import type { ActivityAnswer } from '../../src/shared/activity.js'
import type { MeResponse } from '../../src/shared/account.js'
import type { ReadingAnswer } from '../../src/shared/contributing.js'
import type { MyFieldAnswer } from '../../src/shared/my-field.js'
import type { DrawAnswer } from '../../src/shared/reading-mode.js'
import { addPerson, addPicture, closeBiAppLogin, connectAsOwner, openBiAppLogin, removePeople, removePictures, type TestPerson } from './helpers.js'

const origin = 'http://localhost:5173'

let owner: pg.Client
let db: Database
const people: TestPerson[] = []
const pictures: string[] = []
const labelIds: string[] = []
const tokens = new Map<string, TestPerson>()

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 4 })
  ;({ send, read } = api())
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await owner.query(`update public.settings set value = '10' where key = 'pair_min_field_pictures'`)
  await owner.query('delete from public.reports where target_type = $1 and target_id = any($2::bigint[])', ['image', pictures])
  await removePictures(owner, pictures)
  await removePeople(owner, people)
  await owner.query('delete from public.image_labels where label_id = any($1::bigint[])', [labelIds])
  await owner.query('delete from public.labels where id = any($1::bigint[])', [labelIds])
  // What these tests queued counts as dealt with, for the files that run after this one.
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

/** A signed-in person, and the cookie that says so. */
async function curator(): Promise<{ person: TestPerson; cookie: string; handle: string }> {
  const person = await addPerson(owner)
  people.push(person)
  const token = randomBytes(16).toString('hex')
  tokens.set(token, person)
  const { rows } = await owner.query<{ handle: string }>('select handle from public.users where id = $1', [person.userId])
  return { person, cookie: `${accessCookie}=${token}`, handle: rows[0]!.handle }
}

// Supabase Auth's token check, standing in: it knows the tokens above.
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

function api() {
  const app = buildApp(routes, { allowedOrigins: new Set([origin]) }, { auth, db, uploadLinks: null, processor: null, background: () => undefined })
  const send = (method: string, path: string, cookie: string, body: unknown = {}, from = origin) =>
    app.request(path, {
      method,
      headers: { Origin: from, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    })
  const read = (path: string, cookie: string) => app.request(path, { headers: { Cookie: cookie } })
  return { send, read }
}

// Built once the database is connected.
let send: ReturnType<typeof api>['send']
let read: ReturnType<typeof api>['read']

async function picture(uploader: TestPerson): Promise<string> {
  const id = await addPicture(owner, uploader)
  pictures.push(id)
  return id
}

// A label, put on the given pictures by the owner on someone's behalf. With `others`, they add it to
// the first pictures, one each, so more people have given it.
async function labelOn(images: readonly string[], by: TestPerson, others: readonly TestPerson[] = []): Promise<{ id: string; text: string }> {
  const text = `f${randomBytes(4).toString('hex')}`
  const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [text])
  const id = rows[0]!.id
  labelIds.push(id)
  for (const [i, image] of images.entries()) {
    await owner.query(
      `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
       values ($1, $2, $3, $4, 2, 'image')`,
      [image, id, (others[i] ?? by).userId, text],
    )
  }
  return { id, text }
}

// An open field with `size` live pictures, and `hidden` more that are hidden. It opens with three
// pictures from three people; pictures added only to open it are hidden afterwards, and it stays open.
async function field(size: number, uploader: TestPerson, options: { hidden?: number } = {}) {
  const live = []
  for (let i = 0; i < size; i += 1) live.push(await picture(uploader))
  const hidden = []
  for (let i = 0; i < Math.max(3 - size, 0) + (options.hidden ?? 0); i += 1) hidden.push(await picture(uploader))
  const helpers = [await addPerson(owner), await addPerson(owner)]
  people.push(...helpers)
  const label = await labelOn([...hidden, ...live], uploader, helpers)
  await owner.query(`update public.images set status = 'hidden' where id = any($1::bigint[])`, [hidden])
  return { label, live, hidden }
}

async function save(cookie: string, image: string): Promise<void> {
  expect((await send('PUT', `/api/images/${image}/save`, cookie)).status).toBe(200)
}

async function count(query: string, values: readonly unknown[]): Promise<number> {
  const { rows } = await owner.query<{ n: string }>(query, [...values])
  return Number(rows[0]!.n)
}

const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error
const myField = async (cookie: string, query = '') => (await (await read(`/api/me/field${query}`, cookie)).json()) as MyFieldAnswer
const idsOf = (answer: MyFieldAnswer) => (answer.kind === 'pictures' ? answer.pictures.map((p) => String(p.id)) : [])
const activity = async (cookie: string, query = '') => (await (await read(`/api/activity${query}`, cookie)).json()) as ActivityAnswer
const unseen = async (cookie: string) => ((await (await read('/api/me', cookie)).json()) as MeResponse).activityUnseen
const draw = (cookie: string, body: { labels?: number[]; keep?: number } = {}) => send('POST', '/api/reading/draw', cookie, body)
const drawn = async (cookie: string, body: { labels?: number[]; keep?: number } = {}) => {
  const response = await draw(cookie, body)
  expect(response.status).toBe(200)
  return (await response.json()) as DrawAnswer
}

/** Lets someone draw again this minute, as if the minute had passed. */
async function resetDraws(person: TestPerson): Promise<void> {
  await owner.query(`delete from public.rate_limits where user_id = $1 and action = 'draw'`, [person.userId])
}

describe('every route', () => {
  it('is only for someone signed in', async () => {
    expect((await read('/api/me/field', '')).status).toBe(401)
    expect((await read('/api/activity', '')).status).toBe(401)
    expect((await send('POST', '/api/activity/seen', '', { until: '1-upload-1' })).status).toBe(401)
    expect((await draw('')).status).toBe(401)
  })

  it('is never cached, and refuses a write from another site', async () => {
    const { cookie } = await curator()
    for (const response of [await read('/api/me/field', cookie), await read('/api/activity', cookie), await draw(cookie)]) {
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    }
    expect((await send('POST', '/api/reading/draw', cookie, {}, 'https://elsewhere.example')).status).toBe(403)
    expect((await send('POST', '/api/activity/seen', cookie, { until: '1-upload-1' }, 'https://elsewhere.example')).status).toBe(403)
  })
})

describe('My field', () => {
  it('shows only your own saves, newest saved first, and nobody else\'s', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const bea = await curator()
    const [first, second, theirs] = [await picture(uploader), await picture(uploader), await picture(uploader)]
    await save(ada.cookie, first)
    await save(ada.cookie, second)
    await save(bea.cookie, theirs)
    expect(idsOf(await myField(ada.cookie))).toEqual([second, first])
    expect(idsOf(await myField(bea.cookie))).toEqual([theirs])
    // A place from someone else's saves finds nothing.
    expect(idsOf(await myField(ada.cookie, `?after=${theirs}`))).toEqual([])
    expect(idsOf(await myField(ada.cookie, `?after=${second}`))).toEqual([first])
  })

  it('leaves out a picture while it\'s hidden, and has it back when it returns', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const shown = await picture(uploader)
    await save(ada.cookie, shown)
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [shown])
    expect(idsOf(await myField(ada.cookie))).toEqual([])
    await owner.query(`update public.images set status = 'live' where id = $1`, [shown])
    expect(idsOf(await myField(ada.cookie))).toEqual([shown])
  })

  it('searches only your saves, by label', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const [tagged, other, notSaved] = [await picture(uploader), await picture(uploader), await picture(uploader)]
    const { text } = await labelOn([tagged, notSaved], uploader)
    await save(ada.cookie, tagged)
    await save(ada.cookie, other)
    const found = await myField(ada.cookie, `?q=${encodeURIComponent(text)}`)
    expect(found.kind).toBe('pictures')
    expect(idsOf(found)).toEqual([tagged])
    expect((await myField(ada.cookie, `?q=${encodeURIComponent('zzz' + randomBytes(4).toString('hex'))}`)).kind).toBe('nothing')
  })
})

describe('Activity', () => {
  it('shows new pictures and labels newest first, by username only, and pages without repeats', async () => {
    const uploader = await curator()
    const ada = await curator()
    const shown = await picture(uploader.person)
    const { id: label } = await labelOn([shown], ada.person)
    const answer = await activity(ada.cookie)
    expect(answer.items.length).toBeLessThanOrEqual(20)
    const [newest, next] = answer.items
    expect(newest).toMatchObject({ kind: 'label', by: ada.handle, label: { id: Number(label) }, flagged: false })
    expect(next).toMatchObject({ kind: 'upload', by: uploader.handle, label: null })
    expect(String(newest!.picture.id)).toBe(shown)
    expect(JSON.stringify(answer)).not.toContain(uploader.person.userId)
    expect(JSON.stringify(answer)).not.toContain(ada.person.userId)

    const firstPage = await activity(ada.cookie, '?limit=20')
    if (firstPage.next !== null) {
      const later = await activity(ada.cookie, `?limit=20&before=${firstPage.next}`)
      const seen = new Set(firstPage.items.map((item) => item.place))
      for (const item of later.items) expect(seen.has(item.place)).toBe(false)
    }
    expect((await read('/api/activity?limit=7', ada.cookie)).status).toBe(400)
    expect((await read('/api/activity?before=nonsense', ada.cookie)).status).toBe(400)
  })

  it('leaves out pictures that aren\'t live and public', async () => {
    const uploader = await curator()
    const ada = await curator()
    const shown = await picture(uploader.person)
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [shown])
    const answer = await activity(ada.cookie, '?limit=50')
    expect(answer.items.map((item) => String(item.picture.id))).not.toContain(shown)
  })

  it('says Flagged only for your own flags', async () => {
    const uploader = await curator()
    const [ada, bea] = [await curator(), await curator()]
    const shown = await picture(uploader.person)
    expect((await send('POST', '/api/flags', ada.cookie, { picture: Number(shown), reason: 'Not right.' })).status).toBe(200)
    const forAda = (await activity(ada.cookie)).items.find((item) => String(item.picture.id) === shown && item.kind === 'upload')
    const forBea = (await activity(bea.cookie)).items.find((item) => String(item.picture.id) === shown && item.kind === 'upload')
    expect(forAda?.flagged).toBe(true)
    expect(forBea?.flagged).toBe(false)
  })

  it('counts what others did since you last looked, never your own, and at most 99', async () => {
    const uploader = await curator()
    const ada = await curator()
    expect(await unseen(ada.cookie)).toBeLessThanOrEqual(99)
    const newest = (await activity(ada.cookie)).items[0]!
    const seen = await send('POST', '/api/activity/seen', ada.cookie, { until: newest.place })
    expect(seen.status).toBe(200)
    expect(seen.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await unseen(ada.cookie)).toBe(0)

    await picture(ada.person)
    expect(await unseen(ada.cookie)).toBe(0)
    await picture(uploader.person)
    expect(await unseen(ada.cookie)).toBe(1)

    // Seen can't move back to an older place.
    expect((await send('POST', '/api/activity/seen', ada.cookie, { until: newest.place })).status).toBe(200)
    expect(await unseen(ada.cookie)).toBe(1)

    for (let i = 0; i < 100; i += 1) await picture(uploader.person)
    expect(await unseen(ada.cookie)).toBe(99)
  })

  it('writes nothing when seen wouldn\'t move', async () => {
    const ada = await curator()
    const newest = (await activity(ada.cookie)).items[0]!
    expect((await send('POST', '/api/activity/seen', ada.cookie, { until: newest.place })).status).toBe(200)
    const version = async () =>
      (await owner.query<{ xmin: string }>('select xmin::text from public.activity_reads where user_id = $1', [ada.person.userId])).rows[0]?.xmin
    const before = await version()
    expect(before).toBeDefined()
    for (let i = 0; i < 3; i += 1) expect((await send('POST', '/api/activity/seen', ada.cookie, { until: newest.place })).status).toBe(200)
    expect(await version()).toBe(before)
  })

  it('never marks seen past the present', async () => {
    const uploader = await curator()
    const ada = await curator()
    const future = `${Date.UTC(2999, 0, 1) * 1000}-upload-1`
    expect((await send('POST', '/api/activity/seen', ada.cookie, { until: future })).status).toBe(200)
    await picture(uploader.person)
    expect(await unseen(ada.cookie)).toBe(1)
    expect((await send('POST', '/api/activity/seen', ada.cookie, { until: 'soon' })).status).toBe(400)
    expect((await send('POST', '/api/activity/seen', ada.cookie, { until: future, also: 1 })).status).toBe(400)
  })
})

describe('Activity and changes to details', () => {
  it('shows each field before and after, by username, to flag by anyone but who made it', async () => {
    const ada = await curator()
    const bea = await curator()
    const image = await picture(bea.person)
    expect((await send('PATCH', `/api/images/${image}`, ada.cookie, { year: { value: '1988' }, title: { unknown: true } })).status).toBe(200)
    const rowFor = async (cookie: string) => (await activity(cookie)).items.find((item) => String(item.picture.id) === image && item.kind === 'edit')!

    const forAda = await rowFor(ada.cookie)
    expect(forAda).toMatchObject({
      by: ada.handle,
      mine: true,
      flagged: false,
      label: null,
      labels: [],
      edit: { changes: [{ field: 'year', from: null, to: '1988' }] },
    })
    const forBea = await rowFor(bea.cookie)
    expect(forBea.mine).toBe(false)
    expect((await send('POST', '/api/flags', bea.cookie, { picture: Number(image), edit: forBea.edit!.id, reason: 'Wrong year.' })).status).toBe(200)
    expect((await rowFor(bea.cookie)).flagged).toBe(true)
    expect((await rowFor(ada.cookie)).flagged).toBe(false)

    // A row's place pages like any other's.
    const after = await activity(bea.cookie, `?limit=50&before=${forBea.place}`)
    expect(after.items.some((item) => item.place === forBea.place)).toBe(false)
  })

  it('counts them for others, and keeps a gone account\'s without its name', async () => {
    const ada = await curator()
    const bea = await curator()
    const image = await picture(bea.person)
    const newest = (await activity(bea.cookie)).items[0]!
    await send('POST', '/api/activity/seen', bea.cookie, { until: newest.place })
    const before = await unseen(bea.cookie)
    await send('PATCH', `/api/images/${image}`, ada.cookie, { title: { value: 'A new name' } })
    expect(await unseen(bea.cookie)).toBe(before + 1)

    await owner.query(`update public.users set status = 'deleted', deleted_at = now() where id = $1`, [ada.person.userId])
    const row = (await activity(bea.cookie)).items.find((item) => String(item.picture.id) === image && item.kind === 'edit')
    expect(row).toMatchObject({ by: '', mine: false })
    expect(await unseen(bea.cookie)).toBe(before + 1)
  })
})

describe('Reading Mode draws', () => {
  it('draws two different live pictures from the library, with their labels', async () => {
    const ada = await curator()
    const answer = await drawn(ada.cookie)
    // No field was asked for, so nothing fell back.
    expect(answer.fromLibrary).toBe(false)
    expect(answer.pictures).toHaveLength(2)
    const [a, b] = answer.pictures
    expect(a!.id).not.toBe(b!.id)
    expect(Array.isArray(a!.labels)).toBe(true)
    expect(await count(`select count(*) as n from public.images where id = any($1::bigint[]) and status = 'live'`, [[a!.id, b!.id]])).toBe(2)
  })

  it('never draws a picture from the field that isn\'t live and public, over 1,000 draws', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const { label, live, hidden } = await field(3, uploader, { hidden: 5 })
    // One of each way a picture is out of view; a private one too.
    const [restricted, removed, quarantined, privately] = hidden.slice(1) as [string, string, string, string]
    await owner.query(`update public.images set status = 'restricted' where id = $1`, [restricted])
    await owner.query(`update public.images set status = 'removed' where id = $1`, [removed])
    await owner.query(`update public.images set status = 'quarantined' where id = $1`, [quarantined])
    await owner.query(`update public.images set status = 'live', visibility = 'private' where id = $1`, [privately])
    for (let i = 0; i < 1000; i += 1) {
      if (i % 25 === 0) await resetDraws(ada.person)
      const answer = await drawn(ada.cookie, { labels: [Number(label.id)] })
      expect(answer.fromLibrary).toBe(false)
      for (const one of answer.pictures) {
        expect(live).toContain(String(one.id))
        expect(hidden).not.toContain(String(one.id))
      }
    }
  }, 60_000)

  it('keeps one side on Skip, and refuses to keep a picture that wasn\'t drawn for you', async () => {
    const uploader = (await curator()).person
    const [ada, bea] = [await curator(), await curator()]
    const { label } = await field(4, uploader)
    const first = await drawn(ada.cookie, { labels: [Number(label.id)] })
    const kept = first.pictures[0]!.id
    const skipped = await drawn(ada.cookie, { labels: [Number(label.id)], keep: kept })
    expect(skipped.pictures[0]!.id).toBe(kept)
    expect(skipped.pictures[1]!.id).not.toBe(kept)
    const refused = await draw(bea.cookie, { labels: [Number(label.id)], keep: kept })
    expect(refused.status).toBe(409)
    expect(await errorOf(refused)).toBe('That picture can\'t stay. Draw again.')
  })

  it('falls back to the library for a small field, and says so', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const { label } = await field(1, uploader)
    expect((await drawn(ada.cookie, { labels: [Number(label.id)] })).fromLibrary).toBe(true)
  })

  it('counts a draw toward the limit even when a picture went during it, and asks to draw again', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const { label, live } = await field(2, uploader)
    // A live picture whose web sizes aren't made can be drawn, but not shown.
    await owner.query('update public.image_files set web_version = null where image_id = $1', [live[0]])
    const spent = () =>
      count(`select coalesce(sum(n), 0) as n from public.rate_limits where user_id = $1 and action = 'draw'`, [ada.person.userId])
    const refused = await draw(ada.cookie, { labels: [Number(label.id)] })
    expect(refused.status).toBe(409)
    expect(await errorOf(refused)).toBe('Draw again.')
    expect(await spent()).toBe(1)
  })

  it('keeps to the draw limit, in words, and to ten labels', async () => {
    const ada = await curator()
    await owner.query(
      `insert into public.rate_limits (user_id, action, window_start, n)
       values ($1, 'draw', date_bin('1 minute', now(), timestamptz '2000-01-01 00:00+00'), 1000)`,
      [ada.person.userId],
    )
    const over = await draw(ada.cookie)
    expect(over.status).toBe(429)
    expect(await errorOf(over)).toMatch(/^That's as many draws as you can make for now\. Try again in/)
    expect((await draw(ada.cookie, { labels: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] })).status).toBe(400)
    expect((await draw(ada.cookie, { also: true } as never)).status).toBe(400)
  })
})

describe('pairs', () => {
  // These fields are small, so let their draws count for pairs while they run.
  beforeAll(async () => {
    await owner.query(`update public.settings set value = '2' where key = 'pair_min_field_pictures'`)
  })
  afterAll(async () => {
    await owner.query(`update public.settings set value = '10' where key = 'pair_min_field_pictures'`)
  })

  const pairs = (a: number, b: number) =>
    count('select count(*) as n from public.pair_events where image_a = $1 and image_b = $2', [Math.min(a, b), Math.max(a, b)])
  const writers = async (a: number, b: number) => {
    const { rows } = await owner.query<{ writers: number }>('select writers from public.pairs where image_a = $1 and image_b = $2', [
      Math.min(a, b),
      Math.max(a, b),
    ])
    return rows[0]?.writers ?? 0
  }

  it('records a reading or label written beside a picture drawn for you, and counts each writer once', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const { label } = await field(2, uploader)
    const answer = await drawn(ada.cookie, { labels: [Number(label.id)] })
    const [left, right] = answer.pictures.map((p) => p.id) as [number, number]

    for (let i = 0; i < 10; i += 1) {
      const written = await send('POST', `/api/images/${left}/readings`, ada.cookie, { text: `Seen together ${i}.`, pairedWith: right })
      expect(written.status).toBe(200)
    }
    const labelled = await send('POST', `/api/images/${right}/labels`, ada.cookie, { text: `p${randomBytes(4).toString('hex')}`, pairedWith: left })
    expect(labelled.status).toBe(200)
    expect(await pairs(left, right)).toBe(11)
    expect(await writers(left, right)).toBe(1)
  })

  it('saves what was written but records no pair when the pictures weren\'t drawn together for you', async () => {
    const uploader = (await curator()).person
    const [ada, bea] = [await curator(), await curator()]
    const { label } = await field(2, uploader)
    const answer = await drawn(ada.cookie, { labels: [Number(label.id)] })
    const [left, right] = answer.pictures.map((p) => p.id) as [number, number]
    const elsewhere = Number(await picture(uploader))

    const theirs = await send('POST', `/api/images/${left}/readings`, bea.cookie, { text: 'Not drawn for me.', pairedWith: right })
    expect(theirs.status).toBe(200)
    const notDrawn = await send('POST', `/api/images/${left}/readings`, ada.cookie, { text: 'Beside another.', pairedWith: elsewhere })
    expect(notDrawn.status).toBe(200)
    const itself = await send('POST', `/api/images/${left}/readings`, ada.cookie, { text: 'Beside itself.', pairedWith: left })
    expect(itself.status).toBe(200)
    expect(((await theirs.json()) as ReadingAnswer).reading.text).toBe('Not drawn for me.')
    expect(await pairs(left, right)).toBe(0)
    expect(await pairs(left, elsewhere)).toBe(0)
    expect(await count('select count(*) as n from public.readings where image_id = $1', [left])).toBe(3)

    // A label already on the picture adds nothing, so records nothing.
    const already = await send('POST', `/api/images/${left}/labels`, ada.cookie, { text: label.text, pairedWith: right })
    expect(already.status).toBe(200)
    expect(await pairs(left, right)).toBe(0)
  })

  it('goes when what was written goes', async () => {
    const uploader = (await curator()).person
    const ada = await curator()
    const { label } = await field(2, uploader)
    const answer = await drawn(ada.cookie, { labels: [Number(label.id)] })
    const [left, right] = answer.pictures.map((p) => p.id) as [number, number]
    const written = (await (await send('POST', `/api/images/${left}/readings`, ada.cookie, { text: 'Gone soon.', pairedWith: right })).json()) as ReadingAnswer
    expect(await pairs(left, right)).toBe(1)
    await owner.query('delete from public.readings where id = $1', [written.reading.id])
    expect(await pairs(left, right)).toBe(0)
  })
})

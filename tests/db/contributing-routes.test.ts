// The routes for contributing on a picture (pull request 21), against the local Supabase: the API
// built as api/index.ts builds it, with a stand-in for Supabase Auth's token check (the database
// still checks the session itself). Each route is for someone signed in, is never cached, says what
// happened in words, and does only what the database lets that person do.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/server/app.js'
import { accessCookie } from '../../src/server/auth/cookies.js'
import type { AuthService } from '../../src/server/auth/supabase-auth.js'
import { createDatabase, type Database } from '../../src/server/db/database.js'
import { routes } from '../../src/server/routes/index.js'
import {
  readingMaxChars,
  type AddLabelAnswer,
  type LikeAnswer,
  type MyPictureAnswer,
  type ReadingAnswer,
} from '../../src/shared/contributing.js'
import { addPerson, addPicture, closeBiAppLogin, connectAsOwner, openBiAppLogin, removePeople, removePictures, type PictureOptions, type TestPerson } from './helpers.js'

const origin = 'http://localhost:5173'

let owner: pg.Client
let db: Database
const people: TestPerson[] = []
const pictures: string[] = []
const labelTexts: string[] = []
const tokens = new Map<string, TestPerson>()

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 4 })
  ;({ send, read } = api())
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await owner.query('delete from public.reports where target_type = $1 and target_id = any($2::bigint[])', ['image', pictures])
  await removePictures(owner, pictures)
  await removePeople(owner, people)
  await owner.query('delete from public.image_labels where label_id in (select id from public.labels where text = any($1::text[]))', [labelTexts])
  await owner.query('delete from public.labels where text = any($1::text[])', [labelTexts])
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
  const app = buildApp(
    routes,
    { allowedOrigins: new Set([origin]) },
    { auth, db, uploadLinks: null, processor: null, background: () => undefined },
  )
  const send = (method: string, path: string, cookie: string, body: unknown = {}) =>
    app.request(path, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    })
  const read = (path: string, cookie: string) => app.request(path, { headers: { Cookie: cookie } })
  return { send, read }
}

// Built once the database is connected.
let send: ReturnType<typeof api>['send']
let read: ReturnType<typeof api>['read']

async function picture(uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  return id
}

/** A label text nobody else has, so no other test opens its field. */
function freshText(): string {
  const text = `c${randomBytes(4).toString('hex')}`
  labelTexts.push(text)
  return text
}

async function labelId(text: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>('select id from public.labels where text = $1', [text])
  return rows[0]!.id
}

/** A label already on a picture, added by someone, straight into the database. */
async function linked(image: string, text: string, by: TestPerson): Promise<string> {
  await owner.query('insert into public.labels (text) values ($1) on conflict (text) do nothing', [text])
  const id = await labelId(text)
  await owner.query(
    `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
     values ($1, $2, $3, $4, 2, 'image')`,
    [image, id, by.userId, text],
  )
  return id
}

async function readingBy(author: TestPerson, image: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.readings (image_id, author_id, text) values ($1, $2, 'A reading.') returning id`,
    [image, author.userId],
  )
  return rows[0]!.id
}

async function count(query: string, values: readonly unknown[]): Promise<number> {
  const { rows } = await owner.query<{ n: string }>(query, [...values])
  return Number(rows[0]!.n)
}

/** Uses up a limit for this window, as if they'd done it all already. */
async function useUp(person: TestPerson, action: string, span: '1 hour' | '1 day', n: number): Promise<void> {
  await owner.query(
    `insert into public.rate_limits (user_id, action, window_start, n)
     values ($1, $2, date_bin($3::interval, now(), timestamptz '2000-01-01 00:00+00'), $4)
     on conflict (user_id, action, window_start) do update set n = excluded.n`,
    [person.userId, action, span, n],
  )
}

const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error

describe('every route', () => {
  it('is only for someone signed in', async () => {
    const image = await picture((await curator()).person)
    const calls: [string, string, unknown?][] = [
      ['GET', `/api/me/images/${image}`],
      ['POST', `/api/images/${image}/labels`, { text: 'a room' }],
      ['DELETE', `/api/images/${image}/labels/1`],
      ['POST', `/api/images/${image}/labels/1/removal`, { reason: 'Wrong.' }],
      ['POST', `/api/images/${image}/readings`, { text: 'Hello.' }],
      ['DELETE', '/api/readings/1'],
      ['POST', '/api/readings/1/restore'],
      ['PUT', '/api/readings/1/like'],
      ['DELETE', '/api/readings/1/like'],
      ['PUT', `/api/images/${image}/save`],
      ['DELETE', `/api/images/${image}/save`],
      ['POST', '/api/flags', { picture: Number(image), reason: 'Wrong.' }],
      ['PATCH', `/api/images/${image}`, { title: { value: 'Mine' } }],
      ['DELETE', `/api/images/${image}`],
    ]
    for (const [method, path, body] of calls) {
      const response = method === 'GET' ? await read(path, '') : await send(method, path, '', body ?? {})
      expect(response.status, `${method} ${path}`).toBe(401)
    }
    // Nothing was saved, and the picture is still there.
    expect(await count('select count(*) as n from public.images where id = $1', [image])).toBe(1)
  })

  it('is never cached, and refuses a write from another site or that isn\'t JSON', async () => {
    const { person, cookie } = await curator()
    const image = await picture(person)
    const mine = await read(`/api/me/images/${image}`, cookie)
    expect(mine.status).toBe(200)
    expect(mine.headers.get('Cache-Control')).toBe('private, no-store')
    const saved = await send('PUT', `/api/images/${image}/save`, cookie)
    expect(saved.headers.get('Cache-Control')).toBe('private, no-store')

    const app = buildApp(routes, { allowedOrigins: new Set([origin]) }, { auth, db, uploadLinks: null, processor: null, background: () => undefined })
    const elsewhere = await app.request(`/api/images/${image}`, {
      method: 'DELETE',
      headers: { Origin: 'https://elsewhere.example', 'Content-Type': 'application/json', Cookie: cookie },
      body: '{}',
    })
    expect(elsewhere.status).toBe(403)
    const form = await app.request(`/api/images/${image}`, {
      method: 'DELETE',
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: '',
    })
    expect(form.status).toBe(415)
    expect(await count('select count(*) as n from public.images where id = $1', [image])).toBe(1)
  })

  it('refuses input it doesn\'t expect', async () => {
    const { person, cookie } = await curator()
    const image = await picture(person)
    expect((await send('POST', `/api/images/${image}/labels`, cookie, { text: 'a', extra: 1 })).status).toBe(400)
    expect((await send('DELETE', `/api/images/${image}/save`, cookie, { now: true })).status).toBe(400)
    // A path that isn't an id answers "not found", as every route's does.
    expect((await send('POST', '/api/images/0/readings', cookie, { text: 'Hi.' })).status).toBe(404)
    expect((await send('POST', '/api/flags', cookie, { picture: '1', reason: 'x' })).status).toBe(400)
  })
})

describe('what the person has done on a picture', () => {
  it('answers only their own: labels, readings, likes, saves, flags and requests', async () => {
    const uploader = await curator()
    const me = await curator()
    const other = await curator()
    const image = await picture(uploader.person)
    const mineText = freshText()
    const theirsText = freshText()
    const mine = await linked(image, mineText, me.person)
    const theirs = await linked(image, theirsText, other.person)
    const myReading = await readingBy(me.person, image)
    const theirReading = await readingBy(other.person, image)
    await readingBy(other.person, image)
    await owner.query('insert into public.reading_likes (reading_id, user_id) values ($1, $2)', [theirReading, me.person.userId])
    await owner.query('insert into public.reading_likes (reading_id, user_id) values ($1, $2)', [myReading, other.person.userId])
    await owner.query('insert into public.saves (image_id, user_id) values ($1, $2)', [image, other.person.userId])

    const before = (await (await read(`/api/me/images/${image}`, me.cookie)).json()) as MyPictureAnswer
    expect(before).toMatchObject({ uploadedByMe: false, saved: false, flagged: false, liked: [Number(theirReading)], removalRequested: [] })
    expect(before.myLabels.map((label) => label.id)).toEqual([Number(mine)])
    expect(before.myReadings.map((reading) => reading.id)).toEqual([Number(myReading)])

    await send('PUT', `/api/images/${image}/save`, me.cookie)
    await send('POST', '/api/flags', me.cookie, { picture: Number(image), reason: 'Not a picture.' })
    await send('POST', `/api/images/${image}/labels/${theirs}/removal`, me.cookie, { reason: 'Wrong.' })
    const after = (await (await read(`/api/me/images/${image}`, me.cookie)).json()) as MyPictureAnswer
    expect(after).toMatchObject({ saved: true, flagged: true, removalRequested: [Number(theirs)] })

    // The uploader sees it's theirs, and none of the others' saves, flags or requests.
    const theirs2 = (await (await read(`/api/me/images/${image}`, uploader.cookie)).json()) as MyPictureAnswer
    expect(theirs2).toMatchObject({ uploadedByMe: true, saved: false, flagged: false, myLabels: [], myReadings: [], liked: [], removalRequested: [] })
  })

  it('answers 404 for a picture they can\'t see', async () => {
    const { person, cookie } = await curator()
    const hidden = await picture(person, { status: 'hidden' })
    expect((await read(`/api/me/images/${hidden}`, cookie)).status).toBe(404)
    expect((await read('/api/me/images/999999997', cookie)).status).toBe(404)
  })
})

describe('adding a label', () => {
  it('says whether it is waiting, opened a field, was added to an open one, or was there already', async () => {
    const first = await curator()
    const second = await curator()
    const third = await curator()
    const text = freshText()
    const [one, two, three, four] = [
      await picture(first.person),
      await picture(first.person),
      await picture(first.person),
      await picture(first.person),
    ]

    const add = async (who: { cookie: string }, image: string, typed: string) => {
      const response = await send('POST', `/api/images/${image}/labels`, who.cookie, { text: typed })
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('private, no-store')
      return (await response.json()) as AddLabelAnswer
    }

    // Typed with capitals and spaces around it; saved as the normaliser says.
    const waiting = await add(first, one, `  ${text.toUpperCase()} `)
    expect(waiting).toEqual({ outcome: 'waiting', label: { id: waiting.label.id, text, initials: null, isSentence: false, images: 1, open: false } })
    expect((await add(second, two, text)).outcome).toBe('waiting')
    // A field opens once 3 people have given its label (Sahor, 2026-12-13).
    const opened = await add(third, three, text)
    expect(opened).toMatchObject({ outcome: 'opened', label: { images: 3, open: true } })
    expect((await add(first, four, text)).outcome).toBe('added')
    expect((await add(second, four, text)).outcome).toBe('already')

    // The raw text and the normaliser's version are kept with it.
    const { rows } = await owner.query<{ raw_text: string; context: string; added_by: string }>(
      'select raw_text, context, added_by from public.image_labels where image_id = $1 and label_id = $2',
      [one, await labelId(text)],
    )
    expect(rows).toEqual([{ raw_text: text.toUpperCase(), context: 'image', added_by: first.person.userId }])
  })

  it('refuses what can\'t be a label, a hidden label, and a picture they can\'t see', async () => {
    const { person, cookie } = await curator()
    const image = await picture(person)
    const slash = await send('POST', `/api/images/${image}/labels`, cookie, { text: 'this/that' })
    expect(slash.status).toBe(400)
    expect(await errorOf(slash)).toContain('"/"')
    expect((await send('POST', `/api/images/${image}/labels`, cookie, { text: '   ' })).status).toBe(400)

    const hiddenText = freshText()
    await owner.query(`insert into public.labels (text, status) values ($1, 'hidden')`, [hiddenText])
    const hidden = await send('POST', `/api/images/${image}/labels`, cookie, { text: hiddenText })
    expect(hidden.status).toBe(400)
    expect(await errorOf(hidden)).toBe('That label can\'t be added.')

    const hiddenPicture = await picture(person, { status: 'hidden' })
    expect((await send('POST', `/api/images/${hiddenPicture}/labels`, cookie, { text: freshText() })).status).toBe(404)
    expect(await count('select count(*) as n from public.image_labels where added_by = $1', [person.userId])).toBe(0)
  })

  it('says when the limit is reached, and when to try again', async () => {
    const { person, cookie } = await curator()
    const image = await picture(person)
    await useUp(person, 'label', '1 hour', 120)
    const response = await send('POST', `/api/images/${image}/labels`, cookie, { text: freshText() })
    expect(response.status).toBe(429)
    expect(await errorOf(response)).toMatch(/^That's as many labels as you can add for now\. Try again in (a minute|\d+ minutes|an hour)\.$/)
  })
})

describe('a label of more than three words', () => {
  it('is refused in words, whole, and none of it is saved', async () => {
    const me = await curator()
    const image = await picture(me.person)
    const response = await send('POST', `/api/images/${image}/labels`, me.cookie, { text: 'a very red dress' })
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toBe('Labels should be only three words.')
    expect(await count('select count(*) as n from public.image_labels where image_id = $1', [image])).toBe(0)
  })
})

describe('deleting your own label, and asking for someone else\'s to come off', () => {
  it('deletes only your own', async () => {
    const me = await curator()
    const other = await curator()
    const image = await picture(other.person)
    const mine = await linked(image, freshText(), me.person)
    const theirs = await linked(image, freshText(), other.person)
    expect((await send('DELETE', `/api/images/${image}/labels/${theirs}`, me.cookie)).status).toBe(404)
    const deleted = await send('DELETE', `/api/images/${image}/labels/${mine}`, me.cookie)
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ deleted: true })
    expect((await send('DELETE', `/api/images/${image}/labels/${mine}`, me.cookie)).status).toBe(404)
    expect(await count(`select count(*) as n from public.image_labels where image_id = $1 and status = 'live'`, [image])).toBe(1)
  })

  it('asks once, however often it\'s asked, and not for your own label', async () => {
    const me = await curator()
    const other = await curator()
    const image = await picture(other.person)
    const theirs = await linked(image, freshText(), other.person)
    const mine = await linked(image, freshText(), me.person)
    for (let i = 0; i < 2; i += 1) {
      const response = await send('POST', `/api/images/${image}/labels/${theirs}/removal`, me.cookie, { reason: '  Not what it shows.  ' })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ requested: true })
    }
    const { rows } = await owner.query<{ reason: string }>(
      `select rr.reason from public.label_removal_requests as rr
       join public.image_labels as il on il.id = rr.image_label_id
       where il.image_id = $1 and rr.requested_by = $2`,
      [image, me.person.userId],
    )
    expect(rows).toEqual([{ reason: 'Not what it shows.' }])

    const own = await send('POST', `/api/images/${image}/labels/${mine}/removal`, me.cookie, { reason: 'Mine.' })
    expect(own.status).toBe(400)
    expect(await errorOf(own)).toBe('That\'s your own label: delete it instead.')
    expect((await send('POST', `/api/images/${image}/labels/999999996/removal`, me.cookie, { reason: 'Gone.' })).status).toBe(404)
    expect((await send('POST', `/api/images/${image}/labels/${theirs}/removal`, me.cookie, { reason: 'x'.repeat(301) })).status).toBe(400)
  })
})

describe('readings', () => {
  it('keeps what was written as plain text, and refuses one that\'s too long', async () => {
    const { person, cookie } = await curator()
    const image = await picture((await curator()).person)
    const response = await send('POST', `/api/images/${image}/readings`, cookie, { text: '<script>alert(1)</script>\r\n\r\n\r\nA second line.   ' })
    expect(response.status).toBe(200)
    const { reading } = (await response.json()) as ReadingAnswer
    expect(reading).toMatchObject({ text: '<script>alert(1)</script>\n\nA second line.', likes: 0, pinned: false })
    const { rows } = await owner.query<{ handle: string }>('select handle from public.users where id = $1', [person.userId])
    expect(reading.author).toBe(rows[0]!.handle)

    const long = await send('POST', `/api/images/${image}/readings`, cookie, { text: 'x'.repeat(readingMaxChars + 1) })
    expect(long.status).toBe(400)
    expect(await errorOf(long)).toBe('That\'s longer than 1,000 characters.')
    expect((await send('POST', `/api/images/${image}/readings`, cookie, { text: 'x'.repeat(readingMaxChars) })).status).toBe(200)
  })

  it('keeps the same longest reading as the database', async () => {
    const { rows } = await owner.query<{ value: string }>(`select value from public.settings where key = 'reading_max_chars'`)
    expect(Number(rows[0]!.value)).toBe(readingMaxChars)
  })

  it('deletes your own, brings it back within the Undo\'s seconds, and not after', async () => {
    const me = await curator()
    const other = await curator()
    const image = await picture(other.person)
    const mine = await readingBy(me.person, image)
    const theirs = await readingBy(other.person, image)
    expect((await send('DELETE', `/api/readings/${theirs}`, me.cookie)).status).toBe(404)
    expect((await send('DELETE', `/api/readings/${mine}`, me.cookie)).status).toBe(200)
    expect((await send('POST', `/api/readings/${mine}/restore`, me.cookie)).status).toBe(200)
    expect(await count(`select count(*) as n from public.readings where id = $1 and status = 'live'`, [mine])).toBe(1)

    expect((await send('DELETE', `/api/readings/${mine}`, me.cookie)).status).toBe(200)
    await owner.query(`update public.readings set deleted_at = now() - interval '11 seconds' where id = $1`, [mine])
    const late = await send('POST', `/api/readings/${mine}/restore`, me.cookie)
    expect(late.status).toBe(409)
    expect(await errorOf(late)).toBe('It\'s too late to bring that back.')
  })

  it('says when the day\'s readings are used up', async () => {
    const { person, cookie } = await curator()
    const image = await picture((await curator()).person)
    await useUp(person, 'reading', '1 day', 20)
    const response = await send('POST', `/api/images/${image}/readings`, cookie, { text: 'One more.' })
    expect(response.status).toBe(429)
    expect(await errorOf(response)).toMatch(/^That's as many readings as you can leave today\. Try again in /)
  })
})

describe('likes', () => {
  it('counts a like once, takes it back, and refuses your own reading or one on your own picture', async () => {
    const uploader = await curator()
    const author = await curator()
    const reader = await curator()
    const image = await picture(uploader.person)
    const reading = await readingBy(author.person, image)

    const like = async (cookie: string, method = 'PUT') => send(method, `/api/readings/${reading}/like`, cookie)
    expect(await (await like(reader.cookie)).json()).toEqual({ liked: true, likes: 1 } satisfies LikeAnswer)
    expect(await (await like(reader.cookie)).json()).toEqual({ liked: true, likes: 1 })
    expect(await (await like(reader.cookie, 'DELETE')).json()).toEqual({ liked: false, likes: 0 })
    expect(await (await like(reader.cookie, 'DELETE')).json()).toEqual({ liked: false, likes: 0 })

    for (const who of [author, uploader]) {
      const refused = await like(who.cookie)
      expect(refused.status).toBe(403)
    }
    expect(await count('select count(*) as n from public.reading_likes where reading_id = $1', [reading])).toBe(0)
    expect((await send('PUT', '/api/readings/999999995/like', reader.cookie)).status).toBe(404)
  })
})

describe('saves and flags', () => {
  it('saves and unsaves, as often as it\'s pressed', async () => {
    const { person, cookie } = await curator()
    const image = await picture((await curator()).person)
    expect(await (await send('PUT', `/api/images/${image}/save`, cookie)).json()).toEqual({ saved: true })
    expect(await (await send('PUT', `/api/images/${image}/save`, cookie)).json()).toEqual({ saved: true })
    expect(await count('select count(*) as n from public.saves where user_id = $1', [person.userId])).toBe(1)
    expect(await (await send('DELETE', `/api/images/${image}/save`, cookie)).json()).toEqual({ saved: false })
    expect(await count('select count(*) as n from public.saves where user_id = $1', [person.userId])).toBe(0)
    const hidden = await picture(person, { status: 'hidden' })
    expect((await send('PUT', `/api/images/${hidden}/save`, cookie)).status).toBe(404)
  })

  it('flags a picture or a label on it once while the first is open', async () => {
    const me = await curator()
    const other = await curator()
    const image = await picture(other.person)
    const theirs = await linked(image, freshText(), other.person)
    for (let i = 0; i < 2; i += 1) {
      expect(await (await send('POST', '/api/flags', me.cookie, { picture: Number(image), reason: 'Not a picture.' })).json()).toEqual({ flagged: true })
      expect((await send('POST', '/api/flags', me.cookie, { picture: Number(image), label: Number(theirs), reason: 'Rude.' })).status).toBe(200)
    }
    const { rows } = await owner.query<{ target_type: string; reason: string }>(
      'select target_type, reason from public.reports where reporter_id = $1 order by target_type',
      [me.person.userId],
    )
    expect(rows).toEqual([
      { target_type: 'image', reason: 'Not a picture.' },
      { target_type: 'image_label', reason: 'Rude.' },
    ])
    expect((await send('POST', '/api/flags', me.cookie, { picture: Number(image), label: 999999994, reason: 'Gone.' })).status).toBe(404)
    expect((await send('POST', '/api/flags', me.cookie, { picture: Number(image), reason: ' \n ' })).status).toBe(400)
  })
})

describe('changing a picture\'s details', () => {
  const change = (image: string, cookie: string, body: unknown) => send('PATCH', `/api/images/${image}`, cookie, body)

  it('changes only what was sent, for anyone signed in, and answers the details as everyone sees them', async () => {
    const me = await curator()
    const image = await picture((await curator()).person)
    await owner.query(`update public.images set title = 'Old', creator = 'Ada', unknown = '{location}' where id = $1`, [image])
    const answer = await change(image, me.cookie, {
      title: { unknown: true },
      year: { value: ' 1988 ' },
      link: { value: 'https://example.com/where' },
    })
    expect(answer.status).toBe(200)
    expect(answer.headers.get('Cache-Control')).toBe('private, no-store')
    const details = { title: null, creator: 'Ada', year: '1988', location: null, unknown: ['title', 'location'], link: 'https://example.com/where' }
    expect(await answer.json()).toEqual({ details })
    expect(((await (await read(`/api/me/images/${image}`, me.cookie)).json()) as MyPictureAnswer).details).toEqual(details)
    const { rows } = await owner.query<{ changes: unknown }>('select changes from public.image_edits where image_id = $1', [image])
    expect(rows).toEqual([
      {
        changes: {
          title: { from: 'Old', to: null },
          year: { from: null, to: '1988' },
          link: { from: null, to: 'https://example.com/where' },
        },
      },
    ])
    expect(
      await count(`select count(*) as n from public.outbox where kind = 'delete_cached' and status = 'pending' and payload -> 'tags' ? $1`, [
        `image:${image}`,
      ]),
    ).toBe(1)

    // Sending what's there already changes nothing, and answers the same.
    expect(await (await change(image, me.cookie, { year: { value: '1988' } })).json()).toEqual({ details })
    expect(await count('select count(*) as n from public.image_edits where image_id = $1', [image])).toBe(1)

    await change(image, me.cookie, { link: { none: true } })
    expect(((await (await read(`/api/me/images/${image}`, me.cookie)).json()) as MyPictureAnswer).details.link).toBeNull()
  })

  it('refuses what can\'t be saved, in words, and saves none of it', async () => {
    const me = await curator()
    const image = await picture(me.person)
    const refused: [unknown, string][] = [
      [{ title: { value: 'x'.repeat(301) } }, 'Keep this to 300 characters or fewer.'],
      [{ creator: { value: 'x'.repeat(301) } }, 'Keep this to 300 characters or fewer.'],
      [{ year: { value: '1'.repeat(61) } }, 'Keep this to 60 characters or fewer.'],
      [{ link: { value: 'javascript:alert(1)' } }, 'Give a web address, such as https://example.com.'],
      [{ link: { value: 'https://' } }, 'Give a web address, such as https://example.com.'],
      [{ link: { value: `https://example.com/${'a'.repeat(2000)}` } }, 'That link is too long.'],
      [{ location: { value: 'a\u0007b' } }, 'That has a character BI can\'t keep. Remove it and try again.'],
      [{ title: { value: '  ' } }, 'Give the title, creator, year and location, or mark each unknown.'],
      // A label list isn't a detail, and a field is one thing or the other.
      [{ labels: ['x'] }, ''],
      [{ title: { value: 'x', unknown: true } }, ''],
      [{ link: { unknown: true } }, ''],
      [{ title: 'x' }, ''],
    ]
    for (const [body, message] of refused) {
      const response = await change(image, me.cookie, body)
      expect(response.status, JSON.stringify(body).slice(0, 60)).toBe(400)
      if (message !== '') expect(await errorOf(response)).toBe(message)
    }
    expect(await count('select count(*) as n from public.image_edits where image_id = $1', [image])).toBe(0)
  })

  it('says gone for a picture nobody may change, and keeps to the day\'s limit', async () => {
    const me = await curator()
    const other = await curator()
    for (const options of [{ status: 'hidden' as const }, { legalHold: true }]) {
      const image = await picture(other.person, options)
      const response = await change(image, me.cookie, { title: { value: 'New' } })
      expect(response.status).toBe(404)
      expect(await errorOf(response)).toBe('That isn\'t there any more.')
    }
    const image = await picture(other.person)
    await useUp(me.person, 'edit', '1 day', 20)
    const response = await change(image, me.cookie, { title: { value: 'New' } })
    expect(response.status).toBe(429)
    expect(await errorOf(response)).toBe('That\'s as many changes as you can save today. Try again tomorrow.')
  })
})

describe('flagging a reading or a change to the details', () => {
  it('flags one on that picture that isn\'t your own, once', async () => {
    const me = await curator()
    const other = await curator()
    const image = await picture(other.person)
    const elsewhere = await picture(other.person)
    const theirs = await readingBy(other.person, image)
    const mine = await readingBy(me.person, image)
    const onElsewhere = await readingBy(other.person, elsewhere)
    await send('PATCH', `/api/images/${image}`, other.cookie, { year: { value: '1990' } })
    await send('PATCH', `/api/images/${image}`, me.cookie, { year: { value: '1991' } })
    const { rows: edits } = await owner.query<{ id: string }>('select id from public.image_edits where image_id = $1 order by id', [image])
    const [theirEdit, myEdit] = edits.map((row) => Number(row.id)) as [number, number]

    const flag = (body: Record<string, unknown>) =>
      send('POST', '/api/flags', me.cookie, { picture: Number(image), reason: 'Wrong.', ...body })
    for (let i = 0; i < 2; i += 1) {
      expect((await flag({ reading: Number(theirs) })).status).toBe(200)
      expect((await flag({ edit: theirEdit })).status).toBe(200)
    }
    for (const body of [{ reading: Number(mine) }, { reading: Number(onElsewhere) }, { edit: myEdit }, { edit: 999999994 }]) {
      const response = await flag(body)
      expect(response.status, JSON.stringify(body)).toBe(404)
      expect(await errorOf(response)).toBe('That isn\'t there any more.')
    }
    expect((await flag({ reading: Number(theirs), edit: theirEdit })).status).toBe(400)
    const { rows } = await owner.query<{ target_type: string; target_id: string }>(
      'select target_type, target_id from public.reports where reporter_id = $1 order by target_type',
      [me.person.userId],
    )
    expect(rows).toEqual([
      { target_type: 'image_edit', target_id: String(theirEdit) },
      { target_type: 'reading', target_id: theirs },
    ])
    const after = (await (await read(`/api/me/images/${image}`, me.cookie)).json()) as MyPictureAnswer
    expect(after.flaggedReadings).toEqual([Number(theirs)])
    expect(after.flagged).toBe(false)
  })
})

describe('deleting your own picture', () => {
  it('deletes only your own, and answers the same when something keeps it', async () => {
    const me = await curator()
    const other = await curator()
    const theirs = await picture(other.person)
    expect((await send('DELETE', `/api/images/${theirs}`, me.cookie)).status).toBe(404)

    const mine = await picture(me.person)
    const deleted = await send('DELETE', `/api/images/${mine}`, me.cookie)
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ deleted: true })
    expect(await count('select count(*) as n from public.images where id = $1', [mine])).toBe(0)
    expect((await send('DELETE', `/api/images/${mine}`, me.cookie)).status).toBe(404)

    const held = await picture(me.person, { legalHold: true })
    const kept = await send('DELETE', `/api/images/${held}`, me.cookie)
    expect(kept.status).toBe(200)
    expect(await kept.json()).toEqual({ deleted: true })
    expect((await read(`/api/me/images/${held}`, me.cookie)).status).toBe(404)
  })
})

// The read routes (pull request 17), against the local Supabase: the API built as api/index.ts builds
// it, with a stand-in for Supabase Auth that fails if a route asks who is signed in. They run on the
// seed's pictures, and on pictures and labels of their own, made here and removed at the end.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/server/app.js'
import { accessCookie, refreshCookie } from '../../src/server/auth/cookies.js'
import type { Auth, AuthService } from '../../src/server/auth/supabase-auth.js'
import { createDatabase, type Database } from '../../src/server/db/database.js'
import { routes } from '../../src/server/routes/index.js'
import type {
  ArticleAnswer,
  ArticlesAnswer,
  FieldAnswer,
  HomeAnswer,
  LabelsAnswer,
  PictureAnswer,
} from '../../src/shared/library.js'
import { readRouteExamples } from '../api/read-route-examples.js'
import {
  addOldLongLabel,
  addPerson,
  addPicture,
  closeBiAppLogin,
  connectAsOwner,
  openBiAppLogin,
  removePeople,
  removePictures,
  type TestPerson,
} from './helpers.js'

const host = 'img-staging.borrowedinstruction.com'

// A cached route never looks at who is asking: this stand-in fails the test if one does.
const untouchable: AuthService = {
  forVisitor: () =>
    new Proxy({} as Auth, {
      get: () => {
        throw new Error('A read route asked who is signed in.')
      },
    }),
}

let owner: pg.Client
let db: Database
let app: ReturnType<typeof buildApp>
const people: TestPerson[] = []
const pictures: string[] = []
const labelTexts: string[] = []
const articleIds: string[] = []

// This run's own names: digits keep the normaliser from correcting them.
const run = randomBytes(4).toString('hex')
const fieldA = `xa${run}`
const fieldB = `xb${run}`
const waiting = `xw${run}`
const alias = `ya${run}`
const nowhere = `zz${run}`
// Two sentences with the same initials: four random letters, a different word under each.
const initials = Array.from(randomBytes(4), (byte) => 'bcdfghjklmnpqrstvwxz'.charAt(byte % 20)).join('')
const sentence = (end: string) => [...initials].map((letter) => `${letter}${run}${end}`).join(' ')
const sentenceOne = sentence('a')
const sentenceTwo = sentence('b')

let p1: string, p2: string, p3: string, p4: string, p5: string, p6: string
const ids: Record<string, number> = {}

async function addLabel(text: string, on: readonly [picture: string, by: TestPerson][]): Promise<number> {
  // Only a label that isn't there is inserted, so one saved before the three-word limit is left alone.
  await owner.query(
    'insert into public.labels (text) select $1 where not exists (select 1 from public.labels where text = $1)',
    [text],
  )
  const { rows } = await owner.query<{ id: string }>('select id from public.labels where text = $1', [text])
  const id = Number(rows[0]!.id)
  labelTexts.push(text)
  // One statement for every link, as the count triggers ask.
  await owner.query(
    `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
     select p.image_id, $1, p.added_by, $2, 2, 'image'
     from unnest($3::bigint[], $4::uuid[]) as p (image_id, added_by)`,
    [id, text, on.map(([picture]) => picture), on.map(([, by]) => by.userId)],
  )
  return id
}

async function get<T>(path: string, cookie?: string): Promise<{ status: number; body: T; headers: Headers }> {
  const response = await app.request(path, cookie === undefined ? {} : { headers: { Cookie: cookie } })
  return { status: response.status, body: (await response.json()) as T, headers: response.headers }
}

const tagsOf = (headers: Headers) => (headers.get('vercel-cache-tag') ?? '').split(',').filter(Boolean)

async function setPicture(id: string, status: 'live' | 'hidden', legalHold = false): Promise<void> {
  await owner.query('update public.images set status = $2, legal_hold = $3 where id = $1', [id, status, legalHold])
}

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 4 })
  app = buildApp(routes, { allowedOrigins: new Set(['http://localhost:5173']), imageHost: host }, { auth: untouchable, db })

  const a = await addPerson(owner)
  const b = await addPerson(owner)
  const c = await addPerson(owner)
  people.push(a, b, c)
  for (const uploader of [a, a, b, a, a, b]) pictures.push(await addPicture(owner, uploader))
  ;[p1, p2, p3, p4, p5, p6] = pictures as [string, string, string, string, string, string]

  // Two open fields (3 people each) with no picture in common, one waiting, and two sentences on one picture.
  ids.a = await addLabel(fieldA, [[p1, a], [p2, c], [p3, b]])
  ids.b = await addLabel(fieldB, [[p4, a], [p5, c], [p6, b]])
  ids.w = await addLabel(waiting, [[p1, a]])
  // Sentences can't be added any more (pull request 26), but search still finds one saved before.
  await addOldLongLabel(owner, sentenceOne)
  await addOldLongLabel(owner, sentenceTwo)
  ids.s1 = await addLabel(sentenceOne, [[p2, a]])
  ids.s2 = await addLabel(sentenceTwo, [[p2, a]])
  await owner.query('insert into public.label_aliases (alias, label_id) values ($1, $2)', [alias, ids.a])

  // A link that isn't a web address, and one that is.
  await owner.query(`update public.images set source_url = 'javascript:alert(1)' where id = $1`, [p4])
  await owner.query(`update public.images set source_url = 'https://example.com/where?from=1', title = 'Found' where id = $1`, [p5])
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await owner.query('delete from public.articles where id = any($1::bigint[])', [articleIds])
  await owner.query('delete from public.label_aliases where alias = $1', [alias])
  await owner.query('delete from public.image_labels where image_id = any($1::bigint[])', [pictures])
  await owner.query('delete from public.labels where text = any($1::text[])', [labelTexts])
  await removePictures(owner, pictures)
  await removePeople(owner, people)
  // What these tests queued counts as dealt with, for the files that run after this one.
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

describe('every read route', () => {
  it.each(Object.values(readRouteExamples))('answers %s to someone signed in exactly as to a visitor, and the CDN keeps it', async (path) => {
    const visitor = await app.request(path)
    const signedIn = await app.request(path, { headers: { Cookie: `${accessCookie}=access-1; ${refreshCookie}=refresh-1` } })
    expect(visitor.status).toBe(200)
    expect(await signedIn.text()).toBe(await visitor.text())
    for (const response of [visitor, signedIn]) {
      expect(response.headers.getSetCookie()).toEqual([])
      expect(response.headers.get('vercel-cdn-cache-control')).toMatch(/^max-age=\d+$/)
      expect(tagsOf(response.headers).length).toBeGreaterThan(0)
    }
  })

  // Security leak 5: the browser gets exactly what a screen shows, never more.
  const refused = new Set(['uploaded_by', 'uploadedBy', 'author_id', 'authorId', 'added_by', 'addedBy', 'user_id', 'userId', 'email',
    'status', 'visibility', 'legal_hold', 'legalHold', 'phash', 'pdq', 'raw_text', 'rawText', 'hash'])
  const keysOf = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.flatMap(keysOf)
      : typeof value === 'object' && value !== null
        ? Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)])
        : []

  it('never sends an account id, an email, a status, a hash or a legal hold', async () => {
    // The examples, and this file's own pictures, one with a link and a title.
    const paths = [...Object.values(readRouteExamples), `/api/field?q=${fieldA}`, `/api/images/${p5}`, `/api/images/${p1}`]
    for (const path of paths) {
      const response = await app.request(path)
      const text = await response.text()
      expect(response.status, path).toBe(200)
      expect(text, path).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
      expect(text, path).not.toContain('@')
      expect(keysOf(JSON.parse(text)).filter((key) => refused.has(key)), path).toEqual([])
    }
  })
})

describe('GET /api/labels', () => {
  it('lists every label in use, open or waiting, with how many pictures carry it, and never when a field opens', async () => {
    const { body, headers } = await get<LabelsAnswer>('/api/labels')
    expect(Object.keys(body)).toEqual(['labels'])
    expect(body.labels.find((label) => label.text === fieldA)).toEqual({
      id: ids.a, text: fieldA, initials: null, isSentence: false, images: 3, open: true,
    })
    expect(body.labels.find((label) => label.text === waiting)).toEqual({
      id: ids.w, text: waiting, initials: null, isSentence: false, images: 1, open: false,
    })
    expect(body.labels.find((label) => label.text === sentenceOne)).toMatchObject({ isSentence: true, initials })
    expect(body.labels.find((label) => label.text === 'masculinity')).toMatchObject({ open: true })
    // A live label no visible picture carries isn't listed.
    expect(body.labels.every((label) => label.images > 0)).toBe(true)
    expect(tagsOf(headers)).toEqual(['labels', 'home'])
  })

  it('leaves out a hidden label, and a label only hidden pictures carry', async () => {
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [ids.b])
    await setPicture(p1, 'hidden')
    try {
      const { body } = await get<LabelsAnswer>('/api/labels')
      expect(body.labels.map((label) => label.text)).not.toContain(fieldB)
      expect(body.labels.map((label) => label.text)).not.toContain(waiting)
      expect(body.labels.find((label) => label.text === fieldA)).toMatchObject({ images: 2, open: true })
    } finally {
      await owner.query(`update public.labels set status = 'live' where id = $1`, [ids.b])
      await setPicture(p1, 'live')
    }
  })
})

describe('GET /api/field', () => {
  it('answers the pictures carrying the label, newest first, tagged with the label', async () => {
    const { status, body, headers } = await get<FieldAnswer>(`/api/field?q=${fieldA}`)
    expect(status).toBe(200)
    expect(body).toMatchObject({ kind: 'pictures', imageHost: host, next: null })
    if (body.kind !== 'pictures') throw new Error('Expected pictures.')
    expect(body.labels.map((label) => label.id)).toEqual([ids.a])
    expect(body.pictures.map((picture) => picture.id)).toEqual([p3, p2, p1].map(Number))
    expect(body.pictures[0]).toEqual({
      id: Number(p3),
      ratio: 0.75,
      tone: null,
      hue: null,
      title: null,
      year: null,
      file: { key: expect.stringMatching(/^[0-9a-f]{32}$/), version: 1 },
    })
    expect(tagsOf(headers)).toEqual(['field', `label:${ids.a}`])
  })

  it('reads the terms in any case, order and spacing, and follows another spelling', async () => {
    const plain = await get<FieldAnswer>(`/api/field?q=${fieldA}`)
    const typed = await get<FieldAnswer>(`/api/field?q=${encodeURIComponent(`  ${fieldA.toUpperCase()} / `)}`)
    expect(typed.body).toEqual(plain.body)
    const spelled = await get<FieldAnswer>(`/api/field?q=${alias}`)
    expect(spelled.body).toEqual(plain.body)
  })

  it('pages with after', async () => {
    const { body } = await get<FieldAnswer>(`/api/field?q=${fieldA}&after=${p2}`)
    expect(body.kind === 'pictures' && body.pictures.map((picture) => picture.id)).toEqual([Number(p1)])
    expect(body.kind === 'pictures' && body.next).toBeNull()
  })

  it('says when a label is still waiting, and never how close it is', async () => {
    const { body, headers } = await get<FieldAnswer>(`/api/field?q=${encodeURIComponent(`${fieldA}/${waiting}`)}`)
    expect(body).toEqual({ kind: 'waiting', label: { id: ids.w, text: waiting, initials: null, isSentence: false, images: 1, open: false } })
    expect(tagsOf(headers)).toEqual(['field', `label:${ids.a}`, `label:${ids.w}`, 'home'])
  })

  it('says when open fields don\'t overlap yet', async () => {
    const { body } = await get<FieldAnswer>(`/api/field?q=${encodeURIComponent(`${fieldA}/${fieldB}`)}`)
    expect(body).toMatchObject({ kind: 'apart', labels: [{ text: fieldA }, { text: fieldB }] })
  })

  it('says when a term matches no label in use, tagged so any takedown clears it', async () => {
    const { body, headers } = await get<FieldAnswer>(`/api/field?q=${encodeURIComponent(`${fieldA}/${nowhere}`)}`)
    expect(body).toEqual({ kind: 'nothing', term: nowhere })
    expect(tagsOf(headers)).toEqual(['field', 'home'])
  })

  it('asks which sentence when initials match several, and finds one when one is left', async () => {
    const { body } = await get<FieldAnswer>(`/api/field?q=${initials}`)
    expect(body.kind).toBe('choose')
    if (body.kind !== 'choose') throw new Error('Expected a choice.')
    expect(body.term).toBe(initials)
    expect(body.options.map((label) => label.text).sort()).toEqual([sentenceOne, sentenceTwo])
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [ids.s2])
    try {
      const one = await get<FieldAnswer>(`/api/field?q=${initials}`)
      expect(one.body).toMatchObject({ kind: 'waiting', label: { text: sentenceOne } })
    } finally {
      await owner.query(`update public.labels set status = 'live' where id = $1`, [ids.s2])
    }
  })

  it('finds a label as it was typed before the normaliser\'s guess', async () => {
    // Labels are saved without spelling correction (2026-11-24): `sofa` stays `sofa`, though the
    // normaliser would correct it to `soft`.
    await addLabel('sofa', [[p4, people[0]!]])
    await addLabel('soft', [[p5, people[0]!]])
    const { body } = await get<FieldAnswer>('/api/field?q=Sofa')
    expect(body).toMatchObject({ kind: 'waiting', label: { text: 'sofa' } })
  })

  it('leaves out a hidden picture, a hidden label on a picture and a hidden label', async () => {
    await setPicture(p2, 'hidden')
    await owner.query(`update public.image_labels set status = 'hidden' where image_id = $1 and label_id = $2`, [p1, ids.a])
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [ids.b])
    try {
      const { body } = await get<FieldAnswer>(`/api/field?q=${fieldA}`)
      expect(body.kind === 'pictures' && body.pictures.map((picture) => picture.id)).toEqual([Number(p3)])
      const hidden = await get<FieldAnswer>(`/api/field?q=${fieldB}`)
      expect(hidden.body).toEqual({ kind: 'nothing', term: fieldB })
    } finally {
      await setPicture(p2, 'live')
      await owner.query(`update public.image_labels set status = 'live' where image_id = $1 and label_id = $2`, [p1, ids.a])
      await owner.query(`update public.labels set status = 'live' where id = $1`, [ids.b])
    }
  })

  it.each([
    ['no label', ''],
    ['only slashes', '/ /'],
    ['six labels', 'a1/b1/c1/d1/e1/f1'],
    ['a label over 100 characters', 'a'.repeat(101)],
    ['a control character', 'red\u0000'],
  ])('refuses %s', async (_, q) => {
    const { status } = await get(`/api/field?q=${encodeURIComponent(q)}`)
    expect(status).toBe(400)
  })

  it.each(['0', '01', '-1', '1.5', '1234567890123456'])('refuses after=%s', async (after) => {
    const { status } = await get(`/api/field?q=${fieldA}&after=${after}`)
    expect(status).toBe(400)
  })
})

describe('GET /api/images/:id', () => {
  it('answers the seed\'s picture 3 with its labels A→Z and its readings, the pinned one first', async () => {
    const { body, headers } = await get<PictureAnswer>('/api/images/3')
    expect(body.imageHost).toBe(host)
    expect(body.picture).toMatchObject({ id: 3, unknown: ['title', 'creator', 'year', 'location'], link: null, creator: null })
    expect(body.labels.map((label) => label.text)).toEqual(['bedroom', 'intimacy', 'masculinity'])
    expect(body.readings.map((reading) => [reading.author, reading.likes, reading.pinned])).toEqual([
      ['ines', 2, true],
      ['mei', 2, false],
      ['kai', 0, false],
    ])
    expect(body.readings[0]?.at).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(tagsOf(headers)).toEqual(['image:3', ...body.labels.map((label) => `label:${label.id}`)])
  })

  it('sends a link only if it\'s a web address', async () => {
    expect((await get<PictureAnswer>(`/api/images/${p4}`)).body.picture.link).toBeNull()
    const found = (await get<PictureAnswer>(`/api/images/${p5}`)).body.picture
    expect(found).toMatchObject({ link: 'https://example.com/where?from=1', title: 'Found', unknown: [] })
  })

  it('answers a hidden picture, held or not, exactly as one that isn\'t there, and keeps neither', async () => {
    const missing = await app.request('/api/images/999999999')
    await setPicture(p6, 'hidden', true)
    try {
      const held = await app.request(`/api/images/${p6}`)
      expect(held.status).toBe(404)
      expect(missing.status).toBe(404)
      expect(await held.text()).toBe(await missing.text())
      expect(held.headers.get('cache-control')).toBe('private, no-store')
    } finally {
      await setPicture(p6, 'live', false)
    }
    // A live picture under a legal hold shows as any other: the hold is never said.
    await owner.query('update public.images set legal_hold = true where id = $1', [p6])
    try {
      const shown = await app.request(`/api/images/${p6}`)
      expect(shown.status).toBe(200)
      expect((await shown.text()).toLowerCase()).not.toContain('hold')
    } finally {
      await owner.query('update public.images set legal_hold = false where id = $1', [p6])
    }
  })

  it('leaves out a label hidden on the picture', async () => {
    await owner.query(`update public.image_labels set status = 'hidden' where image_id = $1 and label_id = $2`, [p1, ids.w])
    try {
      const { body } = await get<PictureAnswer>(`/api/images/${p1}`)
      expect(body.labels.map((label) => label.text)).toEqual([fieldA])
    } finally {
      await owner.query(`update public.image_labels set status = 'live' where image_id = $1 and label_id = $2`, [p1, ids.w])
    }
  })

  it.each(['0', 'abc', '3.0', '1234567890123456'])('answers "not found" to the id %s', async (id) => {
    expect((await get(`/api/images/${id}`)).status).toBe(404)
  })
})

describe('GET /api/home', () => {
  it('answers the rankings, the newest articles and the newest pictures', async () => {
    const { body, headers } = await get<HomeAnswer>('/api/home')
    expect(body.imageHost).toBe(host)
    expect(tagsOf(headers)).toEqual(['home', 'articles'])
    // This file's newest picture is the newest of all.
    expect(body.pictures[0]?.id).toBe(Number(p6))
    expect(body.pictures.length).toBeLessThanOrEqual(30)
    // Each with its labels in use, for the picture game: the same ones an opened picture shows, and no more.
    const { body: labels } = await get<LabelsAnswer>('/api/labels')
    const listed = new Set(labels.labels.map((label) => label.text))
    for (const picture of body.pictures) expect(picture.labels.every((text) => listed.has(text))).toBe(true)
    const [first] = body.pictures.filter((picture) => picture.labels.length > 0)
    const opened = await get<PictureAnswer>(`/api/images/${first?.id}`)
    expect(first?.labels).toEqual(opened.body.labels.map((label) => label.text))
    // Most Readings counts different people, the uploader left out: picture 3 has two.
    expect(body.mostReadings.find((rank) => rank.pictures[0]?.id === 3)).toMatchObject({ n: 2 })
    expect(body.mostReadings.find((rank) => rank.pictures[0]?.id === 3)?.pictures[0]?.labels).toEqual([
      'bedroom',
      'intimacy',
      'masculinity',
    ])
    const labelled = body.mostLabeled.map((rank) => rank.n)
    expect(labelled).toEqual([...labelled].sort((x, y) => y - x))
    expect(body.mostImages.every((rank) => rank.label.open && rank.pictures.length <= 12)).toBe(true)
    expect(body.mostImages.find((rank) => rank.label.text === 'masculinity')?.pictures.length).toBe(10)
    expect(body.articles.length).toBeLessThanOrEqual(4)
  })

  it('leaves a hidden picture and a label hidden on a picture out of the newest', async () => {
    const newest = async (id: string) => (await get<HomeAnswer>('/api/home')).body.pictures.find((picture) => picture.id === Number(id))
    expect((await newest(p1))?.labels).toContain(waiting)
    await owner.query(`update public.image_labels set status = 'hidden' where image_id = $1 and label_id = $2`, [p1, ids.w])
    await setPicture(p6, 'hidden')
    try {
      expect((await newest(p1))?.labels).not.toContain(waiting)
      expect(await newest(p6)).toBeUndefined()
    } finally {
      await owner.query(`update public.image_labels set status = 'live' where image_id = $1 and label_id = $2`, [p1, ids.w])
      await setPicture(p6, 'live')
    }
  })
})

describe('GET /api/articles and /api/articles/:id', () => {
  let published: string
  let draft: string

  beforeAll(async () => {
    const body = JSON.stringify([
      { kind: 'p', text: 'Opening.' },
      { kind: 'image', image_id: Number(p2), caption: 'One' },
      { kind: 'pair', image_ids: [Number(p3), Number(p6)] },
      { kind: 'quote', text: 'Said.' },
    ])
    const made = await owner.query<{ id: string }>(
      `insert into public.articles (title, author_name, cover_image_id, body, status, published_at)
       values ('Newest', 'Justin', $1, $2::jsonb, 'published', now()),
              ('Draft', 'Justin', null, '[]', 'draft', null)
       returning id`,
      [p1, body],
    )
    ;[published, draft] = made.rows.map((row) => row.id) as [string, string]
    articleIds.push(published, draft)
  })

  it('lists published articles, newest first, with their covers, tagged with every cover', async () => {
    const { body, headers } = await get<ArticlesAnswer>('/api/articles')
    expect(body.imageHost).toBe(host)
    expect(body.articles[0]).toMatchObject({ id: Number(published), title: 'Newest', author: 'Justin', subtitle: null, cover: { id: Number(p1) } })
    expect(body.articles.map((article) => article.id)).not.toContain(Number(draft))
    expect(tagsOf(headers)).toEqual(['articles', `image:${p1}`])
    const next = await get<ArticlesAnswer>(`/api/articles?after=${published}`)
    expect(next.body.articles.map((article) => article.id)).toEqual(body.articles.slice(1).map((article) => article.id))
  })

  it('answers an article with its blocks, a picture nobody may see left as a plate', async () => {
    await setPicture(p6, 'hidden')
    try {
      const { body, headers } = await get<ArticleAnswer>(`/api/articles/${published}`)
      expect(body.article.body).toEqual([
        { kind: 'p', text: 'Opening.' },
        { kind: 'image', picture: expect.objectContaining({ id: Number(p2) }), caption: 'One' },
        { kind: 'pair', pictures: [expect.objectContaining({ id: Number(p3) }), null], caption: null },
        { kind: 'quote', text: 'Said.' },
      ])
      // Every picture it names, the hidden one too, so showing it again clears this answer.
      expect(tagsOf(headers)).toEqual(['articles', `article:${published}`, ...[p1, p2, p3, p6].map((id) => `image:${id}`)])
    } finally {
      await setPicture(p6, 'live')
    }
  })

  it('answers a draft as an article that isn\'t there', async () => {
    const missing = await app.request('/api/articles/999999999')
    const hidden = await app.request(`/api/articles/${draft}`)
    expect(hidden.status).toBe(404)
    expect(await hidden.text()).toBe(await missing.text())
  })
})

// Limits, flags, label removal requests, Activity and articles, against the local Supabase: the rate
// limits in the database, flags and requests that each person sees only their own and that give
// nothing away, Activity following visibility, and published articles.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, sql, type Database, type Transaction } from '../../src/server/db/database.js'
import {
  addPerson,
  addPicture,
  closeBiAppLogin,
  connectAsOwner,
  errorCodeOf,
  openBiAppLogin,
  permissionDenied,
  removePeople,
  removePictures,
  type PictureOptions,
  type TestPerson,
} from './helpers.js'

let owner: pg.Client
let db: Database
const people: TestPerson[] = []
const pictures: string[] = []
const labelIds: string[] = []
const articleIds: string[] = []

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner) })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await owner.query('delete from public.articles where id = any($1::bigint[])', [articleIds])
  await removePictures(owner, pictures)
  await owner.query('delete from public.image_labels where label_id = any($1::bigint[])', [labelIds])
  await owner.query('delete from public.labels where id = any($1::bigint[])', [labelIds])
  await removePeople(owner, people)
  await owner.end()
})

async function person(): Promise<TestPerson> {
  const made = await addPerson(owner)
  people.push(made)
  return made
}

async function picture(uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  return id
}

async function label(): Promise<string> {
  const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [
    `c${randomBytes(4).toString('hex')}`,
  ])
  labelIds.push(rows[0]!.id)
  return rows[0]!.id
}

// A label on a picture, added by the owner on someone's behalf, where they said.
async function link(image: string, labelId: string, by: TestPerson, context = 'image'): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
     values ($1, $2, $3, 'as typed', 1, $4) returning id`,
    [image, labelId, by.userId, context],
  )
  return rows[0]!.id
}

async function readingBy(author: TestPerson, image: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.readings (image_id, author_id, text) values ($1, $2, 'A reading.') returning id`,
    [image, author.userId],
  )
  return rows[0]!.id
}

const flag = (type: string, target: string, reason = 'This shouldn\'t be here.') => (tx: Transaction) =>
  tx.query<{ id: string }>(
    sql`insert into public.reports (target_type, target_id, reason) values (${type}, ${target}, ${reason}) returning id`,
  )

// The error a refused query raised, with its code and detail.
async function refusal(attempt: Promise<unknown>): Promise<{ code?: string; detail?: string }> {
  try {
    await attempt
  } catch (error) {
    const { code, detail } = error as { code?: string; detail?: string }
    return { code, detail }
  }
  throw new Error('The query was expected to fail, and it succeeded.')
}

describe('rate limits', () => {
  const limits = {
    readings_per_day: '2',
    likes_per_hour: '1',
    labels_per_hour: '1',
    flags_per_day: '1',
    removal_requests_per_day: '1',
    duplicate_checks_per_hour: '1',
    draws_per_minute: '2',
  }
  const before: Record<string, string> = {}

  // Small limits while these tests run, then back as they were.
  beforeAll(async () => {
    const { rows } = await owner.query<{ key: string; value: unknown }>('select key, value from public.settings where key = any($1)', [
      Object.keys(limits),
    ])
    for (const row of rows) before[row.key] = JSON.stringify(row.value)
    for (const [key, value] of Object.entries(limits)) {
      await owner.query('update public.settings set value = $2::jsonb where key = $1', [key, value])
    }
  })
  afterAll(async () => {
    for (const [key, value] of Object.entries(before)) {
      await owner.query('update public.settings set value = $2::jsonb where key = $1', [key, value])
    }
  })

  const write = (image: string) => (tx: Transaction) =>
    tx.query<{ id: string }>(sql`insert into public.readings (image_id, text) values (${image}, 'Again.') returning id`)

  it('refuse past the limit, say when to try again, and count readings deleted since', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const [first] = await db.asUser(ada, write(shown))
    await db.asUser(ada, write(shown))
    const refused = await refusal(db.asUser(ada, write(shown)))
    expect(refused.code).toBe('BI429')
    expect(refused.detail).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_reading(${first!.id})`))
    expect((await refusal(db.asUser(ada, write(shown)))).code).toBe('BI429')
    const counted = await owner.query(`select n from public.rate_limits where user_id = $1 and action = 'reading'`, [ada.userId])
    expect(counted.rows).toEqual([{ n: 2 }])
  })

  it('count likes taken back and given again', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    const like = (tx: Transaction) => tx.query(sql`insert into public.reading_likes (reading_id) values (${reading})`)
    await db.asUser(bea, like)
    await db.asUser(bea, (tx) => tx.query(sql`delete from public.reading_likes where reading_id = ${reading}`))
    expect((await refusal(db.asUser(bea, like))).code).toBe('BI429')
  })

  it('cover labels, flags, removal requests and duplicate checks', async () => {
    const uploader = await person()
    const ada = await person()
    const [one, two] = [await picture(uploader), await picture(uploader)]
    const labelId = await label()
    const put = (image: string) => (tx: Transaction) =>
      tx.query(sql`
        insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
        values (${image}, ${labelId}, 'x', 1, 'image')`)
    await db.asUser(ada, put(one))
    expect((await refusal(db.asUser(ada, put(two)))).code).toBe('BI429')

    await db.asUser(ada, flag('image', one))
    expect((await refusal(db.asUser(ada, flag('image', two)))).code).toBe('BI429')

    const theirs = [await link(one, await label(), uploader), await link(two, await label(), uploader)]
    const ask = (linkId: string) => (tx: Transaction) =>
      tx.query(sql`insert into public.label_removal_requests (image_label_id, reason) values (${linkId}, 'Not what it shows.')`)
    await db.asUser(ada, ask(theirs[0]!))
    expect((await refusal(db.asUser(ada, ask(theirs[1]!)))).code).toBe('BI429')
  })

  it('cover Reading Mode draws, even when they\'re sent all at once', async () => {
    const ada = await person()
    const draw = (tx: Transaction) => tx.query(sql`select first_image from private.draw_reading_pair('{}', null)`)
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => db.asUser(ada, draw)))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2)
    expect(await refusal(db.asUser(ada, draw))).toMatchObject({ code: 'BI429' })
  })

  it('count nothing done by the owner, and nobody in the app can read or change them', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    for (let i = 0; i < 3; i += 1) await readingBy(ada, shown)
    const counted = await owner.query('select 1 from public.rate_limits where user_id = $1', [ada.userId])
    expect(counted.rows).toEqual([])
    for (const query of [sql`select n from public.rate_limits`, sql`delete from public.rate_limits`]) {
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(sql`select private.spend_limit('reading')`)))).toBe(
      permissionDenied,
    )
  })
})

describe('flags', () => {
  it('a curator flags a picture or a label on it, and sees only their own flags', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const linkId = await link(shown, await label(), uploader)
    await db.asUser(ada, flag('image', shown))
    await db.asUser(ada, flag('image_label', linkId))
    const mine = (tx: Transaction) =>
      tx.query<{ target_type: string }>(sql`select target_type from public.reports where target_id = any(${[shown, linkId]}::bigint[])`)
    expect((await db.asUser(ada, mine)).map((row) => row.target_type).sort()).toEqual(['image', 'image_label'])
    expect(await db.asUser(bea, mine)).toEqual([])
    expect(await errorCodeOf(db.asAnonCached(mine))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, flag('image', shown)))).toBe('23505')
  })

  it('can\'t flag what can\'t be seen, or set a category or status, and a visitor can\'t flag', async () => {
    const uploader = await person()
    const ada = await person()
    const hidden = await picture(uploader, { status: 'hidden' })
    const shown = await picture(uploader)
    expect(await errorCodeOf(db.asUser(ada, flag('image', hidden)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, flag('image', '999999999')))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, flag('label', shown)))).toBe(permissionDenied)
    for (const query of [
      sql`insert into public.reports (target_type, target_id, reason, category) values ('image', ${shown}, 'x', 'other')`,
      sql`insert into public.reports (target_type, target_id, reason, status) values ('image', ${shown}, 'x', 'dismissed')`,
      sql`update public.reports set status = 'dismissed'`,
    ]) {
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
    expect(await errorCodeOf(db.asAnonAction(flag('image', shown)))).toBe(permissionDenied)
  })

  it('keep a label its author deletes while it\'s flagged, answering as for any label', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const labelId = await label()
    const linkId = await link(shown, labelId, ada)
    await db.asUser(bea, flag('image_label', linkId))
    const removed = await db.asUser(ada, (tx) =>
      tx.query<{ ok: boolean }>(sql`select private.delete_my_label(${shown}, ${labelId}) as ok`),
    )
    expect(removed).toEqual([{ ok: true }])
    const kept = await owner.query('select status from public.image_labels where id = $1', [linkId])
    expect(kept.rows).toEqual([{ status: 'removed' }])
  })

  it('outlast what they point to', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const linkId = await link(shown, await label(), ada)
    const [raised] = await db.asUser(bea, flag('image_label', linkId))
    await owner.query(`update public.reports set status = 'actioned', closed_at = now() where id = $1`, [raised!.id])
    await owner.query('delete from public.image_labels where id = $1', [linkId])
    const left = await owner.query('select target_type, target_id from public.reports where id = $1', [raised!.id])
    expect(left.rows).toEqual([{ target_type: 'image_label', target_id: linkId }])
  })
})

describe('label removal requests', () => {
  const ask = (linkId: string) => (tx: Transaction) =>
    tx.query(sql`insert into public.label_removal_requests (image_label_id, reason) values (${linkId}, 'Not what it shows.')`)
  const mine = (tx: Transaction) => tx.query(sql`select image_label_id, status from public.label_removal_requests`)

  it('a curator asks for someone else\'s label to come off, once, and sees only their own requests', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const theirs = await link(shown, await label(), uploader)
    await db.asUser(ada, ask(theirs))
    expect(await db.asUser(ada, mine)).toEqual([{ image_label_id: theirs, status: 'open' }])
    expect(await db.asUser(bea, mine)).toEqual([])
    expect(await errorCodeOf(db.asUser(ada, ask(theirs)))).toBe('23505')
  })

  it('look the same to the person who asked whether the label was erased or kept, so they show no hold', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const held = await picture(uploader, { legalHold: true })
    const free = await picture(uploader)
    const [heldLabel, freeLabel] = [await label(), await label()]
    const onHeld = await link(held, heldLabel, ada)
    const onFree = await link(free, freeLabel, ada)
    await db.asUser(bea, ask(onHeld))
    await db.asUser(bea, ask(onFree))
    for (const [image, labelId] of [[held, heldLabel], [free, freeLabel]] as const) {
      await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_label(${image}, ${labelId})`))
    }
    const seen = await db.asUser(bea, (tx) =>
      tx.query<{ image_label_id: string }>(sql`select image_label_id from public.label_removal_requests order by image_label_id`),
    )
    expect(seen.map((row) => row.image_label_id)).toEqual([onHeld, onFree].sort((x, y) => Number(x) - Number(y)))
  })

  it('isn\'t for your own label, a hidden picture, or a visitor', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const hidden = await picture(uploader, { status: 'hidden' })
    const own = await link(shown, await label(), ada)
    const onHidden = await link(hidden, await label(), uploader)
    expect(await errorCodeOf(db.asUser(ada, ask(own)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, ask(onHidden)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(ask(own)))).toBe(permissionDenied)
  })
})

describe('Activity', () => {
  const feed = (image: string) => (tx: Transaction) =>
    tx.query<{ kind: string; image_label_id: string | null; done_by: string }>(
      sql`select kind, image_label_id, done_by from public.activity where image_id = ${image} order by happened_at, kind desc`,
    )

  it('shows uploads, and labels added afterwards, with who did each', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    await link(shown, await label(), uploader, 'upload')
    const added = await link(shown, await label(), ada, 'reading_mode')
    expect(await db.asUser(ada, feed(shown))).toEqual([
      { kind: 'upload', image_label_id: null, done_by: uploader.userId },
      { kind: 'label', image_label_id: added, done_by: ada.userId },
    ])
    // Activity is for signed-in people only, changes to details included (pull request 26).
    expect(await errorCodeOf(db.asAnonCached(feed(shown)))).toBe(permissionDenied)
  })

  it('can\'t be dodged by saying a label was given while uploading: only the upload\'s own step says so', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const labelId = await label()
    const put = (image: string, context: string) => (tx: Transaction) =>
      tx.query(sql`
        insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
        values (${image}, ${labelId}, 'x', 1, ${context})`)
    expect(await errorCodeOf(db.asUser(ada, put(shown, 'upload')))).toBe(permissionDenied)
    const draft = await picture(ada, { status: 'processing' })
    expect(await errorCodeOf(db.asUser(ada, put(draft, 'upload')))).toBe(permissionDenied)
  })

  it('follows visibility: a hidden picture or label leaves it', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const labelId = await label()
    await link(shown, labelId, ada)
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [labelId])
    expect((await db.asUser(ada, feed(shown))).map((row) => row.kind)).toEqual(['upload'])
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [shown])
    expect(await db.asUser(ada, feed(shown))).toEqual([])
    expect(await db.asUser(await person(), feed(shown))).toEqual([])
  })

  it('keeps each person\'s own "seen until" time, never in the future', async () => {
    const [ada, bea] = [await person(), await person()]
    const seen = (when: string) => (tx: Transaction) =>
      tx.query(sql`
        insert into public.activity_reads (seen_until) values (${when}::timestamptz)
        on conflict (user_id) do update set seen_until = excluded.seen_until`)
    const read = (tx: Transaction) => tx.query<{ user_id: string }>(sql`select user_id from public.activity_reads`)
    await db.asUser(ada, seen('2026-11-01T00:00:00Z'))
    await db.asUser(ada, seen('2026-11-02T00:00:00Z'))
    expect(await db.asUser(ada, read)).toEqual([{ user_id: ada.userId }])
    expect(await db.asUser(bea, read)).toEqual([])
    expect(await errorCodeOf(db.asUser(ada, seen('2999-01-01T00:00:00Z')))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(seen('2026-11-01T00:00:00Z')))).toBe(permissionDenied)
  })
})

describe('articles', () => {
  async function article(status: string, publishedAt: string | null): Promise<string> {
    const { rows } = await owner.query<{ id: string }>(
      `insert into public.articles (title, author_name, status, published_at) values ('A test', 'Someone', $1, $2) returning id`,
      [status, publishedAt],
    )
    articleIds.push(rows[0]!.id)
    return rows[0]!.id
  }

  it('anyone reads the published ones; drafts and ones not yet due stay out', async () => {
    const published = await article('published', '2026-11-01T00:00:00Z')
    const draft = await article('draft', null)
    const later = await article('published', '2999-01-01T00:00:00Z')
    const seen = await db.asAnonCached((tx) =>
      tx.query<{ id: string }>(sql`select id from public.articles where id = any(${[published, draft, later]}::bigint[])`),
    )
    expect(seen).toEqual([{ id: published }])
  })

  it('aren\'t written in the app, and their body is the design system\'s blocks', async () => {
    const ada = await person()
    for (const query of [
      sql`insert into public.articles (title, author_name) values ('x', 'y')`,
      sql`update public.articles set title = 'changed'`,
      sql`delete from public.articles`,
    ]) {
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
    await owner.query(
      `insert into public.articles (title, author_name, body) values ('Blocks', 'Someone', $1::jsonb) returning id`,
      [
        JSON.stringify([
          { kind: 'p', text: 'A paragraph.' },
          { kind: 'quote', text: 'A quote.' },
          { kind: 'image', image_id: 1, caption: 'A caption.' },
          { kind: 'image', image_id: null },
          { kind: 'pair', image_ids: [1, null], caption: 'Two.' },
        ]),
      ],
    ).then(({ rows }) => articleIds.push(rows[0].id))
    for (const body of [
      '{}',
      '[{"kind": "script", "text": "x"}]',
      '[{"text": "no kind"}]',
      '[{"kind": ["p", "script"], "text": "x"}]',
      '[{"kind": "p"}]',
      '[{"kind": "p", "text": "x", "html": "<b>x</b>"}]',
      '[{"kind": "image", "image_id": "1"}]',
      '[{"kind": "pair", "image_ids": [1, 2, 3]}]',
      '[{"kind": "pair", "image_ids": [1, "2"]}]',
    ]) {
      expect(
        await errorCodeOf(owner.query(`insert into public.articles (title, author_name, body) values ('x', 'y', $1::jsonb)`, [body])),
      ).toBe('23514')
    }
  })

  it('include the four placeholder articles from the seed', async () => {
    const seen = await db.asAnonCached((tx) =>
      tx.query<{ id: string; title: string }>(sql`select id, title from public.articles where id between 1 and 4 order by published_at desc`),
    )
    expect(seen.map((row) => row.id)).toEqual(['4', '3', '2', '1'])
  })
})

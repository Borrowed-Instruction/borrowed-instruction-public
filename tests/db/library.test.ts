// The library, against the local Supabase: what anyone may see, what a signed-in person may add and
// delete, what moderators see, when fields open, the counts when changes arrive at once, the
// legal-hold guard, the duplicate check and the seeded placeholder library.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, sql, type Database, type Transaction } from '../../src/server/db/database.js'
import {
  addOldLongLabel,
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
const labelTexts: string[] = []
const hashes: string[] = []

beforeAll(async () => {
  owner = await connectAsOwner()
  // More connections than usual, so the parallel test really runs in parallel.
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 8 })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await removePictures(owner, pictures)
  await owner.query(
    'delete from public.image_labels where label_id in (select id from public.labels where text = any($1::text[]))',
    [labelTexts],
  )
  await owner.query('delete from public.labels where text = any($1::text[])', [labelTexts])
  await owner.query('delete from public.blocked_hashes where id = any($1::bigint[])', [hashes])
  await removePeople(owner, people)
  await owner.end()
})

// Someone, with the role and status given.
async function person(changes: { role?: string; status?: string; twoFactor?: boolean } = {}): Promise<TestPerson> {
  const made = await addPerson(owner)
  people.push(made)
  if (changes.role !== undefined) await owner.query('update public.users set role = $2 where id = $1', [made.userId, changes.role])
  if (changes.status !== undefined) {
    await owner.query(
      `update public.users set status = $2, deleted_at = case when $2 = 'deleted' then now() end where id = $1`,
      [made.userId, changes.status],
    )
  }
  if (changes.twoFactor) await owner.query(`update auth.sessions set aal = 'aal2' where id = $1`, [made.sessionId])
  return made
}

// A picture, removed again after the tests.
async function picture(uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  return id
}

const uniqueText = (words = 1) =>
  Array.from({ length: words }, (_, i) => (i === 0 ? `t${randomBytes(4).toString('hex')}` : `w${i}`)).join(' ')

// A label made by the owner.
async function label(text = uniqueText()): Promise<string> {
  labelTexts.push(text)
  const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [text])
  return rows[0]!.id
}

// A label on a picture, added by the owner on someone's behalf.
async function link(image: string, labelId: string, by: TestPerson): Promise<void> {
  await owner.query(
    `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
     values ($1, $2, $3, 'as typed', 1, 'image')`,
    [image, labelId, by.userId],
  )
}

async function counts(labelId: string) {
  const { rows } = await owner.query<{ image_count: number; contributor_count: number; opened: boolean }>(
    'select image_count, contributor_count, opened_at is not null as opened from public.labels where id = $1',
    [labelId],
  )
  return rows[0]
}

// As a signed-in person: add a label's text if it's new, then put it on a picture.
const addLabel = (image: string, text: string) => async (tx: Transaction) => {
  await tx.query(sql`insert into public.labels (text) values (${text}) on conflict (text) do nothing`)
  const [found] = await tx.query<{ id: string }>(sql`select id from public.labels where text = ${text}`)
  return tx.query<{ id: string; added_by: string }>(sql`
    insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
    values (${image}, ${found?.id ?? null}, ${text}, 1, 'image')
    returning id, added_by`)
}

// As a signed-in person: take their own label off a picture. True if there was one.
const deleteMyLabel = (image: string, labelId: string) => (tx: Transaction) =>
  tx
    .query<{ deleted: boolean }>(sql`select private.delete_my_label(${image}, ${labelId}) as deleted`)
    .then((rows) => rows[0]?.deleted)

const isOpen = (labelId: string) => (tx: Transaction) =>
  tx.query<{ open: boolean }>(sql`select public.label_is_open(${labelId}) as open`).then((rows) => rows[0]?.open)

describe('what anyone may see', () => {
  it('live, public pictures, with what an image address needs, and nothing else', async () => {
    const uploader = await person()
    const shown = await picture(uploader)
    const others = [
      await picture(uploader, { status: 'processing' }),
      await picture(uploader, { status: 'hidden' }),
      await picture(uploader, { status: 'restricted' }),
      await picture(uploader, { status: 'removed' }),
      await picture(uploader, { status: 'quarantined', legalHold: true }),
    ]
    const ids = [shown, ...others]
    const seen = await db.asAnonCached((tx) =>
      tx.query<{ id: string; file_key: string; web_version: number }>(
        sql`select id, file_key, web_version from public.visible_images where id = any(${ids}::bigint[])`,
      ),
    )
    expect(seen).toEqual([{ id: shown, file_key: expect.stringMatching(/^[0-9a-f]{32}$/), web_version: 1 }])
    const direct = await db.asAnonCached((tx) => tx.query(sql`select id from public.images where id = any(${ids}::bigint[])`))
    expect(direct).toEqual([{ id: shown }])
    const files = await db.asAnonCached((tx) =>
      tx.query(sql`select image_id from public.image_files where image_id = any(${ids}::bigint[])`),
    )
    expect(files).toEqual([{ image_id: shown }])
  })

  it('never the legal hold, a hash, or a file the picture no longer shows', async () => {
    const uploader = await person()
    const shown = await picture(uploader)
    await owner.query(
      `insert into public.image_files (image_id, key, content_type, width, height, bytes) values ($1, $2, 'image/png', 10, 10, 10)`,
      [shown, randomBytes(16).toString('hex')],
    )
    for (const query of [
      sql`select legal_hold from public.images`,
      sql`select status_changed_at from public.images`,
      sql`select phash from public.image_files`,
      sql`select pdq from public.image_files`,
      sql`select bytes from public.image_files`,
    ]) {
      expect(await errorCodeOf(db.asAnonCached((tx) => tx.query(query)))).toBe(permissionDenied)
    }
    const files = await db.asAnonCached((tx) => tx.query(sql`select id from public.image_files where image_id = ${shown}`))
    expect(files).toHaveLength(1)
  })

  it('nothing of blocked hashes, upload records, who gave each label, or the text as typed', async () => {
    const curator = await person()
    for (const query of [
      sql`select id from public.blocked_hashes`,
      sql`select id from public.upload_events`,
      sql`select label_id from public.label_contributors`,
      sql`select raw_text from public.image_labels`,
    ]) {
      expect(await errorCodeOf(db.asAnonCached((tx) => tx.query(query)))).toBe(permissionDenied)
      expect(await errorCodeOf(db.asUser(curator, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
  })

  it('live labels, and live labels on pictures they may see, with who added them', async () => {
    const uploader = await person()
    const shown = await picture(uploader)
    const hidden = await picture(uploader, { status: 'hidden' })
    const liveLabel = await label()
    const hiddenLabel = await label()
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [hiddenLabel])
    await link(shown, liveLabel, uploader)
    await link(hidden, liveLabel, uploader)
    const labels = await db.asAnonCached((tx) =>
      tx.query(sql`select id from public.labels where id = any(${[liveLabel, hiddenLabel]}::bigint[])`),
    )
    expect(labels).toEqual([{ id: liveLabel }])
    const links = await db.asAnonCached((tx) =>
      tx.query(sql`select image_id, added_by from public.image_labels where label_id = ${liveLabel}`),
    )
    expect(links).toEqual([{ image_id: shown, added_by: uploader.userId }])
  })

  it('the placeholder library from the seed: ten pictures, with masculinity, body and bedroom open', async () => {
    const seen = await db.asAnonCached((tx) =>
      tx.query<{ id: string }>(sql`select id from public.visible_images where id between 1 and 10 order by id`),
    )
    expect(seen.map((row) => Number(row.id))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    const fields = await db.asAnonCached((tx) =>
      tx.query<{ text: string; open: boolean; image_count: number }>(sql`
        select text, public.label_is_open(id) as open, image_count from public.labels
        where text in ('masculinity', 'body', 'bedroom', 'red', 'film poster') order by text`),
    )
    expect(fields).toEqual([
      { text: 'bedroom', open: true, image_count: 3 },
      { text: 'body', open: true, image_count: 5 },
      { text: 'film poster', open: false, image_count: 1 },
      { text: 'masculinity', open: true, image_count: 10 },
      { text: 'red', open: false, image_count: 2 },
    ])
  })
})

describe('a signed-in person', () => {
  it('sees their own unfinished upload, and nobody else\'s', async () => {
    const ada = await person()
    const bea = await person()
    const draft = await picture(ada, { status: 'processing' })
    const mine = (tx: Transaction) => tx.query(sql`select id, status from public.images where id = ${draft}`)
    expect(await db.asUser(ada, mine)).toEqual([{ id: draft, status: 'processing' }])
    expect(await db.asUser(bea, mine)).toEqual([])
    expect(await db.asUser({ userId: ada.userId, sessionId: crypto.randomUUID() }, mine)).toEqual([])
  })

  it('adds a label, new or not, to a picture: it\'s theirs, and counted at once', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const text = uniqueText()
    labelTexts.push(text)
    const [added] = await db.asUser(ada, addLabel(shown, text))
    expect(added?.added_by).toBe(ada.userId)
    const { rows } = await owner.query('select id, is_sentence, initials, status, opened_at from public.labels where text = $1', [text])
    expect(rows[0]).toMatchObject({ is_sentence: false, initials: null, status: 'live', opened_at: null })
    expect(await counts(rows[0].id)).toEqual({ image_count: 1, contributor_count: 1, opened: false })
    const picked = await owner.query('select label_count from public.images where id = $1', [shown])
    expect(picked.rows[0]?.label_count).toBe(1)
  })

  it('can\'t name anyone else as the one who added it', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const labelId = await label()
    const attempt = db.asUser(ada, (tx) =>
      tx.query(sql`
        insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
        values (${shown}, ${labelId}, ${uploader.userId}, 'x', 1, 'image')`),
    )
    expect(await errorCodeOf(attempt)).toBe(permissionDenied)
  })

  it('can\'t add one to a hidden picture, someone else\'s unfinished upload, or with a hidden label', async () => {
    const uploader = await person()
    const ada = await person()
    const hidden = await picture(uploader, { status: 'hidden' })
    const draft = await picture(uploader, { status: 'processing' })
    const shown = await picture(uploader)
    const hiddenLabel = await label()
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [hiddenLabel])
    const put = (image: string, labelId: string) => (tx: Transaction) =>
      tx.query(sql`
        insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
        values (${image}, ${labelId}, 'x', 1, 'image')`)
    const liveLabel = await label()
    expect(await errorCodeOf(db.asUser(ada, put(hidden, liveLabel)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, put(draft, liveLabel)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, put(shown, hiddenLabel)))).toBe(permissionDenied)
  })

  it('can\'t add one to their own unfinished upload directly: only the upload\'s own step does', async () => {
    const ada = await person()
    const draft = await picture(ada, { status: 'processing' })
    const text = uniqueText()
    labelTexts.push(text)
    expect(await errorCodeOf(db.asUser(ada, addLabel(draft, text)))).toBe(permissionDenied)
  })

  it.each([
    ['limited', { status: 'limited' }],
    ['suspended', { status: 'suspended' }],
  ])('can\'t add labels while %s', async (_case, changes) => {
    const uploader = await person()
    const shown = await picture(uploader)
    const caller = await person(changes)
    const text = uniqueText()
    labelTexts.push(text)
    expect(await errorCodeOf(db.asUser(caller, addLabel(shown, text)))).toBe(permissionDenied)
  })

  it('can\'t add labels with a session that doesn\'t exist, nor can a visitor', async () => {
    const uploader = await person()
    const shown = await picture(uploader)
    const ada = await person()
    const text = uniqueText()
    labelTexts.push(text)
    const forged = { userId: ada.userId, sessionId: crypto.randomUUID() }
    expect(await errorCodeOf(db.asUser(forged, addLabel(shown, text)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(addLabel(shown, text)))).toBe(permissionDenied)
  })

  it('deletes their own label, and the counts follow; never someone else\'s', async () => {
    const uploader = await person()
    const ada = await person()
    const bea = await person()
    const shown = await picture(uploader)
    const other = await picture(uploader)
    const labelId = await label()
    await link(shown, labelId, ada)
    await link(other, labelId, bea)
    expect(await counts(labelId)).toEqual({ image_count: 2, contributor_count: 2, opened: false })
    expect(await db.asUser(ada, deleteMyLabel(other, labelId))).toBe(false)
    expect(await db.asUser(ada, deleteMyLabel(shown, labelId))).toBe(true)
    expect(await db.asUser(ada, deleteMyLabel(shown, labelId))).toBe(false)
    expect(await counts(labelId)).toEqual({ image_count: 1, contributor_count: 1, opened: false })
    const left = await owner.query('select added_by from public.image_labels where label_id = $1', [labelId])
    expect(left.rows).toEqual([{ added_by: bea.userId }])
  })

  it('can\'t delete their labels on a hidden picture, or ones a moderator hid', async () => {
    const uploader = await person()
    const ada = await person()
    const hidden = await picture(uploader)
    const shown = await picture(uploader)
    const labelId = await label()
    await link(hidden, labelId, ada)
    await link(shown, labelId, ada)
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [hidden])
    await owner.query(`update public.image_labels set status = 'hidden' where image_id = $1`, [shown])
    expect(await db.asUser(ada, deleteMyLabel(hidden, labelId))).toBe(false)
    expect(await db.asUser(ada, deleteMyLabel(shown, labelId))).toBe(false)
    const kept = await owner.query('select image_id, status from public.image_labels where label_id = $1 order by image_id', [labelId])
    expect(kept.rows).toEqual([
      { image_id: hidden, status: 'live' },
      { image_id: shown, status: 'hidden' },
    ])
  })

  it('can\'t delete labels while suspended', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const labelId = await label()
    await link(shown, labelId, ada)
    await owner.query(`update public.users set status = 'suspended' where id = $1`, [ada.userId])
    expect(await errorCodeOf(db.asUser(ada, deleteMyLabel(shown, labelId)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(deleteMyLabel(shown, labelId)))).toBe(permissionDenied)
  })

  it.each([
    ['make a picture', sql`insert into public.images (uploaded_by) values (auth.uid())`],
    ['change a picture\'s status', sql`update public.images set status = 'live'`],
    ['delete a picture', sql`delete from public.images`],
    ['add a file', sql`insert into public.image_files (image_id, key, content_type, width, height, bytes) values (1, 'x', 'image/png', 1, 1, 1)`],
    ['change a count', sql`update public.labels set image_count = 99`],
    ['open a field', sql`update public.labels set opened_at = now()`],
    ['delete a label', sql`delete from public.labels`],
    ['hide a label on a picture', sql`update public.image_labels set status = 'hidden'`],
    ['take a label off a picture', sql`delete from public.image_labels`],
    ['add a spelling', sql`insert into public.label_aliases (alias, label_id) values ('x', 1)`],
    ['block a hash', sql`insert into public.blocked_hashes (pdq, reason) values (repeat('0', 256)::bit(256), 'other')`],
    ['record an upload', sql`insert into public.upload_events (image_id, user_id) values (1, auth.uid())`],
  ])('can\'t %s directly', async (_case, query) => {
    const ada = await person()
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
  })
})

describe('moderators', () => {
  it('signed in with two factors, see hidden pictures and labels; without, they don\'t', async () => {
    const uploader = await person()
    const hidden = await picture(uploader, { status: 'hidden' })
    const hiddenLabel = await label()
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [hiddenLabel])
    await link(hidden, hiddenLabel, uploader)
    const look = async (tx: Transaction) => [
      (await tx.query(sql`select id from public.images where id = ${hidden}`)).length,
      (await tx.query(sql`select id from public.labels where id = ${hiddenLabel}`)).length,
      (await tx.query(sql`select id from public.image_labels where image_id = ${hidden}`)).length,
    ]
    expect(await db.asUser(await person({ role: 'moderator', twoFactor: true }), look)).toEqual([1, 1, 1])
    expect(await db.asUser(await person({ role: 'moderator' }), look)).toEqual([0, 0, 0])
  })

  it('still can\'t read a picture\'s legal hold directly', async () => {
    const moderator = await person({ role: 'moderator', twoFactor: true })
    expect(await errorCodeOf(db.asUser(moderator, (tx) => tx.query(sql`select legal_hold from public.images`)))).toBe(
      permissionDenied,
    )
  })
})

describe('labels', () => {
  it('saved before the three-word limit are still sentences, with initials worked out by the database', async () => {
    const short = await label(uniqueText(3))
    const long = uniqueText(4)
    labelTexts.push(long)
    const sentence = await addOldLongLabel(owner, long)
    const { rows } = await owner.query(
      'select id, is_sentence, initials from public.labels where id = any($1::bigint[]) order by id',
      [[short, sentence]],
    )
    expect(rows).toEqual([
      { id: short, is_sentence: false, initials: null },
      { id: sentence, is_sentence: true, initials: expect.stringMatching(/^t[w]{3}$/) },
    ])
  })

  it.each([['a/b'], [' leading'], ['two  spaces'], ['tab\there'], ['']])('refuse text like %j', async (text) => {
    expect(await errorCodeOf(owner.query('insert into public.labels (text) values ($1)', [text]))).toBe('23514')
  })
})

describe('fields', () => {
  it('open at 3 people (Sahor, 2026-12-13), not at 4 pictures from 2', async () => {
    const ada = await person()
    const bea = await person()
    const cy = await person()
    const labelId = await label()
    for (let i = 0; i < 3; i += 1) await link(await picture(ada), labelId, ada)
    expect(await counts(labelId)).toEqual({ image_count: 3, contributor_count: 1, opened: false })
    await link(await picture(bea), labelId, bea)
    expect(await counts(labelId)).toEqual({ image_count: 4, contributor_count: 2, opened: false })
    expect(await db.asAnonCached(isOpen(labelId))).toBe(false)
    await link(await picture(cy), labelId, cy)
    expect(await counts(labelId)).toEqual({ image_count: 5, contributor_count: 3, opened: true })
    expect(await db.asAnonCached(isOpen(labelId))).toBe(true)
  })

  it('stay open once opened, even when a label comes off and the counts drop', async () => {
    const ada = await person()
    const bea = await person()
    const cy = await person()
    const labelId = await label()
    const first = await picture(ada)
    await link(first, labelId, ada)
    await link(await picture(bea), labelId, bea)
    await link(await picture(cy), labelId, cy)
    expect(await counts(labelId)).toEqual({ image_count: 3, contributor_count: 3, opened: true })
    await owner.query('delete from public.image_labels where image_id = $1 and label_id = $2', [first, labelId])
    expect(await counts(labelId)).toEqual({ image_count: 2, contributor_count: 2, opened: true })
    expect(await db.asAnonCached(isOpen(labelId))).toBe(true)
  })

  it('aren\'t open while none of their pictures can be seen, or while the label is hidden', async () => {
    const ada = await person()
    const bea = await person()
    const cy = await person()
    const labelId = await label()
    const mine = [await picture(ada), await picture(bea), await picture(cy)]
    await link(mine[0]!, labelId, ada)
    await link(mine[1]!, labelId, bea)
    await link(mine[2]!, labelId, cy)
    await owner.query(`update public.images set status = 'hidden' where id = any($1::bigint[])`, [mine])
    expect(await counts(labelId)).toEqual({ image_count: 0, contributor_count: 0, opened: true })
    expect(await db.asAnonCached(isOpen(labelId))).toBe(false)
    await owner.query(`update public.images set status = 'live' where id = any($1::bigint[])`, [mine])
    expect(await counts(labelId)).toEqual({ image_count: 3, contributor_count: 3, opened: true })
    expect(await db.asAnonCached(isOpen(labelId))).toBe(true)
    await owner.query(`update public.labels set status = 'hidden' where id = $1`, [labelId])
    expect(await db.asUser(await person({ role: 'moderator', twoFactor: true }), isOpen(labelId))).toBe(false)
  })
})

describe('counts, when many changes arrive at once', () => {
  it('stay right, without deadlocks, when people add the same labels to pictures in parallel', async () => {
    const uploader = await person()
    const curators: TestPerson[] = []
    for (let i = 0; i < 6; i += 1) curators.push(await person())
    const shared = [uniqueText(), uniqueText()]
    labelTexts.push(...shared)
    const targets: string[] = []
    for (let i = 0; i < 12; i += 1) targets.push(await picture(uploader))
    // Each curator puts both labels on two pictures, as an upload will (the new labels in one
    // statement, in text order, then the links in one statement), half of them in the opposite order.
    await Promise.all(
      targets.map((image, i) =>
        db.asUser(curators[i % 6]!, async (tx) => {
          await tx.query(sql`
            insert into public.labels (text) select unnest(${[...shared].sort()}::text[]) on conflict (text) do nothing`)
          const found = await tx.query<{ id: string; text: string }>(
            sql`select id, text from public.labels where text = any(${shared}::text[])`,
          )
          const order = i % 2 === 0 ? shared : [...shared].reverse()
          const ids = order.map((text) => found.find((row) => row.text === text)?.id ?? null)
          await tx.query(sql`
            insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
            select ${image}, unnest(${ids}::bigint[]), 'as typed', 1, 'image'`)
        }),
      ),
    )
    const { rows } = await owner.query<{ text: string; image_count: number; contributor_count: number; opened: boolean }>(
      `select text, image_count, contributor_count, opened_at is not null as opened
       from public.labels where text = any($1::text[]) order by text`,
      [shared],
    )
    for (const row of rows) expect(row).toMatchObject({ image_count: 12, contributor_count: 6, opened: true })
    const people = await owner.query<{ n: number }>(
      'select n from public.label_contributors where label_id in (select id from public.labels where text = any($1::text[]))',
      [shared],
    )
    expect(people.rows.map((row) => row.n)).toEqual(Array(12).fill(2))
    const onPictures = await owner.query<{ label_count: number }>('select label_count from public.images where id = any($1::bigint[])', [
      targets,
    ])
    expect(onPictures.rows.map((row) => row.label_count)).toEqual(Array(12).fill(2))
  })
})

describe('the legal-hold guard', () => {
  it('won\'t let a held picture be removed', async () => {
    const held = await picture(await person(), { status: 'hidden', legalHold: true })
    expect(await errorCodeOf(owner.query(`update public.images set status = 'removed' where id = $1`, [held]))).toBe('23514')
  })

  it('won\'t let a held picture, its files or its labels be deleted, even by the owner', async () => {
    const ada = await person()
    const held = await picture(ada, { legalHold: true })
    const labelId = await label()
    await link(held, labelId, ada)
    expect(await errorCodeOf(owner.query('delete from public.images where id = $1', [held]))).toBe('55000')
    expect(await errorCodeOf(owner.query('delete from public.image_files where image_id = $1', [held]))).toBe('55000')
    expect(await errorCodeOf(owner.query('delete from public.image_labels where image_id = $1', [held]))).toBe('55000')
  })

  it('keeps a held picture\'s label for moderators when its author deletes it, and says nothing of the hold', async () => {
    const uploader = await person()
    const ada = await person()
    const held = await picture(uploader, { legalHold: true })
    const free = await picture(uploader)
    const labelId = await label()
    await link(held, labelId, ada)
    await link(free, labelId, ada)
    expect(await db.asUser(ada, deleteMyLabel(held, labelId))).toBe(true)
    expect(await db.asUser(ada, deleteMyLabel(free, labelId))).toBe(true)
    const rows = await owner.query('select image_id, status from public.image_labels where label_id = $1', [labelId])
    expect(rows.rows).toEqual([{ image_id: held, status: 'removed' }])
    expect(await counts(labelId)).toEqual({ image_count: 0, contributor_count: 0, opened: false })
    const seen = (tx: Transaction) => tx.query(sql`select id from public.image_labels where label_id = ${labelId}`)
    expect(await db.asUser(ada, seen)).toEqual([])
    expect(await db.asUser(await person({ role: 'moderator', twoFactor: true }), seen)).toHaveLength(1)
  })

  it('never lets anything on a quarantined picture be deleted', async () => {
    const ada = await person()
    const quarantined = await picture(ada, { status: 'quarantined' })
    const labelId = await label()
    await link(quarantined, labelId, ada)
    expect(await errorCodeOf(owner.query('delete from public.images where id = $1', [quarantined]))).toBe('55000')
    expect(await errorCodeOf(owner.query('delete from public.image_files where image_id = $1', [quarantined]))).toBe('55000')
    expect(await errorCodeOf(owner.query('delete from public.image_labels where image_id = $1', [quarantined]))).toBe('55000')
    expect(await db.asUser(ada, deleteMyLabel(quarantined, labelId))).toBe(false)
  })
})

describe('the duplicate check', () => {
  const randomBits = (length: number) => Array.from(randomBytes(length), (byte) => (byte & 1 ? '1' : '0')).join('')
  // The same bits with the first `count` flipped.
  const flip = (bits: string, count: number) =>
    [...bits].map((bit, i) => (i < count ? (bit === '1' ? '0' : '1') : bit)).join('')
  // The check the upload's steps run. No app role can call it, so the owner does here.
  const check = async (phash: string | null, pdq: string | null) =>
    (
      await owner.query<{ verdict: string; picture: string | null }>(
        'select verdict, picture from private.match_upload($1::bit(64), $2::bit(256))',
        [phash, pdq],
      )
    ).rows

  async function block(pdq: string, reason: string): Promise<string> {
    const { rows } = await owner.query<{ id: string }>(
      'insert into public.blocked_hashes (pdq, reason) values ($1::bit(256), $2) returning id',
      [pdq, reason],
    )
    hashes.push(rows[0]!.id)
    return rows[0]!.id
  }

  it('finds a visible picture whose hash is close, and answers its id', async () => {
    const ada = await person()
    const phash = randomBits(64)
    const shown = await picture(ada, { phash })
    expect(await check(flip(phash, 3), null)).toEqual([{ verdict: 'duplicate', picture: shown }])
    expect(await check(flip(phash, 20), null)).toEqual([{ verdict: 'none', picture: null }])
  })

  it('ignores hidden pictures and unfinished uploads', async () => {
    const ada = await person()
    const hiddenHash = randomBits(64)
    await picture(ada, { status: 'hidden', phash: hiddenHash })
    expect(await check(hiddenHash, null)).toEqual([{ verdict: 'none', picture: null }])
    const draftHash = randomBits(64)
    await picture(ada, { status: 'processing', phash: draftHash })
    expect(await check(draftHash, null)).toEqual([{ verdict: 'none', picture: null }])
  })

  it('answers blocked for a blocked hash, by each reason\'s distance; not once lifted', async () => {
    const ada = await person()
    const copyright = randomBits(256)
    const childSafety = randomBits(256)
    const copyrightId = await block(copyright, 'copyright')
    await block(childSafety, 'child_safety')
    expect(await check(null, flip(copyright, 5))).toEqual([{ verdict: 'blocked', picture: null }])
    expect(await check(null, flip(copyright, 25))).toEqual([{ verdict: 'none', picture: null }])
    expect(await check(null, flip(childSafety, 25))).toEqual([{ verdict: 'blocked', picture: null }])
    await owner.query(
      `update public.blocked_hashes set lifted_at = now(), lifted_by = $2, lift_reason = 'a test' where id = $1`,
      [copyrightId, ada.userId],
    )
    expect(await check(null, copyright)).toEqual([{ verdict: 'none', picture: null }])
  })

  it('says blocked before duplicate', async () => {
    const ada = await person()
    const phash = randomBits(64)
    const pdq = randomBits(256)
    await picture(ada, { phash })
    await block(pdq, 'other')
    expect(await check(phash, pdq)).toEqual([{ verdict: 'blocked', picture: null }])
  })

  it('can\'t be run by anyone with hashes of their choosing: only an upload\'s own steps run it', async () => {
    const ada = await person()
    const bits = randomBits(64)
    const direct = (tx: Transaction) => tx.query(sql`select verdict from private.match_upload(${bits}::bit(64), null)`)
    expect(await errorCodeOf(db.asUser(ada, direct))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(direct))).toBe(permissionDenied)
    // The check a signed-in person could once call is gone ("no such function").
    const old = (tx: Transaction) => tx.query(sql`select verdict from private.check_duplicate(${bits}::bit(64), null, null)`)
    expect(await errorCodeOf(db.asUser(ada, old))).toBe('42883')
  })
})

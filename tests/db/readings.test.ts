// Readings, likes, saves and pairs, against the local Supabase: who may write, like, save and
// delete; the counts and the pin; deleting with Undo and the clean-up; Reading Mode draws and the
// pairs they prove; the rankings for Home; and the seeded readings.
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

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner) })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await removePictures(owner, pictures)
  await owner.query('delete from public.image_labels where label_id = any($1::bigint[])', [labelIds])
  await owner.query('delete from public.labels where id = any($1::bigint[])', [labelIds])
  await removePeople(owner, people)
  await owner.end()
})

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

async function picture(uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  return id
}

// A label, put on the given pictures by the owner on someone's behalf. With `others`, they add it to
// the first pictures, one each, so more people have given it.
async function labelOn(images: readonly string[], by: TestPerson, others: readonly TestPerson[] = []): Promise<string> {
  const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [
    `r${randomBytes(4).toString('hex')}`,
  ])
  const id = rows[0]!.id
  labelIds.push(id)
  for (const [i, image] of images.entries()) {
    await owner.query(
      `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
       values ($1, $2, $3, 'as typed', 1, 'image')`,
      [image, id, (others[i] ?? by).userId],
    )
  }
  return id
}

// A reading written by the owner on someone's behalf, at the time given.
async function readingBy(author: TestPerson, image: string, createdAt = 'now()'): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.readings (image_id, author_id, text, created_at) values ($1, $2, 'A reading.', ${createdAt}) returning id`,
    [image, author.userId],
  )
  return rows[0]!.id
}

async function likeBy(liker: TestPerson, reading: string): Promise<void> {
  await owner.query('insert into public.reading_likes (reading_id, user_id) values ($1, $2)', [reading, liker.userId])
}

const write = (image: string, text: string) => (tx: Transaction) =>
  tx.query<{ id: string; author_id: string }>(
    sql`insert into public.readings (image_id, text) values (${image}, ${text}) returning id, author_id`,
  )

const like = (reading: string) => (tx: Transaction) =>
  tx.query(sql`insert into public.reading_likes (reading_id) values (${reading})`)

const call = (query: ReturnType<typeof sql>) => (tx: Transaction) =>
  tx.query<{ answer: boolean }>(query).then((rows) => rows[0]?.answer)

async function readingState(reading: string) {
  const { rows } = await owner.query<{ status: string; like_count: number }>(
    'select status, like_count from public.readings where id = $1',
    [reading],
  )
  return rows[0]
}

async function pictureState(image: string) {
  const { rows } = await owner.query<{ reading_count: number; pinned_reading_id: string | null }>(
    'select reading_count, pinned_reading_id from public.images where id = $1',
    [image],
  )
  return rows[0]
}

describe('readings', () => {
  it('a curator writes one on a visible picture: it\'s theirs, counted, and anyone may read it', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const [written] = await db.asUser(ada, write(shown, 'Everyone is posing.\n\nFor someone outside the frame.'))
    expect(written?.author_id).toBe(ada.userId)
    expect(await pictureState(shown)).toEqual({ reading_count: 1, pinned_reading_id: null })
    const seen = await db.asAnonCached((tx) =>
      tx.query(sql`
        select r.text, u.handle is not null as has_username, r.like_count
        from public.readings as r join public.users as u on u.id = r.author_id
        where r.image_id = ${shown}`),
    )
    expect(seen).toEqual([{ text: 'Everyone is posing.\n\nFor someone outside the frame.', has_username: true, like_count: 0 }])
  })

  it('can\'t be longer than the setting, nor hold other control characters or extra blank lines', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    expect(await errorCodeOf(db.asUser(ada, write(shown, 'x'.repeat(1001))))).toBe('22001')
    await db.asUser(ada, write(shown, 'x'.repeat(1000)))
    for (const text of ['', ' leading', 'trailing\n', 'a\tb', 'a\u0007b', 'a\n\n\nb', 'a\r\nb']) {
      expect(await errorCodeOf(db.asUser(ada, write(shown, text)))).toBe('23514')
    }
  })

  it('can\'t be written on a picture that isn\'t live and public, nor by a visitor or a made-up session', async () => {
    const uploader = await person()
    const ada = await person()
    const hidden = await picture(uploader, { status: 'hidden' })
    const draft = await picture(ada, { status: 'processing' })
    const shown = await picture(uploader)
    expect(await errorCodeOf(db.asUser(ada, write(hidden, 'x')))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, write(draft, 'x')))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(write(shown, 'x')))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser({ userId: ada.userId, sessionId: crypto.randomUUID() }, write(shown, 'x')))).toBe(
      permissionDenied,
    )
  })

  it('can\'t name anyone else as the author, nor set a count or a status', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    for (const query of [
      sql`insert into public.readings (image_id, text, author_id) values (${shown}, 'x', ${uploader.userId})`,
      sql`insert into public.readings (image_id, text, like_count) values (${shown}, 'x', 99)`,
      sql`insert into public.readings (image_id, text, status) values (${shown}, 'x', 'hidden')`,
      sql`update public.readings set text = 'changed'`,
      sql`delete from public.readings`,
    ]) {
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
  })

  it('follow their picture: hidden with it, back with it; moderators see them', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    const look = (tx: Transaction) => tx.query(sql`select id from public.readings where id = ${reading}`)
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [shown])
    expect(await db.asAnonCached(look)).toEqual([])
    expect(await db.asUser(ada, look)).toEqual([])
    expect(await db.asUser(await person({ role: 'moderator', twoFactor: true }), look)).toHaveLength(1)
    await owner.query(`update public.images set status = 'live' where id = $1`, [shown])
    expect(await db.asAnonCached(look)).toHaveLength(1)
  })

})

describe('likes', () => {
  it('one per person, not on your own reading, and pressing again takes it back', async () => {
    const uploader = await person()
    const ada = await person()
    const bea = await person()
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    await db.asUser(bea, like(reading))
    expect(await readingState(reading)).toMatchObject({ like_count: 1 })
    expect(await errorCodeOf(db.asUser(bea, like(reading)))).toBe('23505')
    expect(await errorCodeOf(db.asUser(ada, like(reading)))).toBe(permissionDenied)
    await db.asUser(bea, (tx) => tx.query(sql`delete from public.reading_likes where reading_id = ${reading}`))
    expect(await readingState(reading)).toMatchObject({ like_count: 0 })
  })

  it('can\'t be given by the uploader to a reading on their own picture', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    expect(await errorCodeOf(db.asUser(uploader, like(reading)))).toBe(permissionDenied)
  })

  it('are never shown to anyone but the person who liked', async () => {
    const uploader = await person()
    const ada = await person()
    const bea = await person()
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    await likeBy(bea, reading)
    const likes = (tx: Transaction) => tx.query(sql`select reading_id from public.reading_likes where reading_id = ${reading}`)
    expect(await errorCodeOf(db.asAnonCached(likes))).toBe(permissionDenied)
    expect(await db.asUser(ada, likes)).toEqual([])
    expect(await db.asUser(await person({ role: 'moderator', twoFactor: true }), likes)).toEqual([])
    expect(await db.asUser(bea, likes)).toEqual([{ reading_id: reading }])
  })

  it('can\'t be given to a hidden reading, or a reading on a hidden picture, or by a visitor', async () => {
    const uploader = await person()
    const ada = await person()
    const bea = await person()
    const shown = await picture(uploader)
    const hiddenPicture = await picture(uploader, { status: 'hidden' })
    const hiddenReading = await readingBy(ada, shown)
    await owner.query(`update public.readings set status = 'hidden' where id = $1`, [hiddenReading])
    const onHidden = await readingBy(ada, hiddenPicture)
    expect(await errorCodeOf(db.asUser(bea, like(hiddenReading)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(bea, like(onHidden)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(like(hiddenReading)))).toBe(permissionDenied)
  })
})

describe('the pinned reading', () => {
  it('needs 2 likes; ties go to the earlier reading', async () => {
    const uploader = await person()
    const [ada, bea, cai, dev] = [await person(), await person(), await person(), await person()]
    const shown = await picture(uploader)
    const earlier = await readingBy(ada, shown, `now() - interval '1 hour'`)
    const later = await readingBy(bea, shown)
    await likeBy(cai, earlier)
    expect(await readingState(earlier)).toMatchObject({ like_count: 1 })
    expect((await pictureState(shown))?.pinned_reading_id).toBeNull()
    await likeBy(cai, later)
    await likeBy(dev, later)
    expect((await pictureState(shown))?.pinned_reading_id).toBe(later)
    await likeBy(dev, earlier)
    expect((await pictureState(shown))?.pinned_reading_id).toBe(earlier)
  })

  it('moves when the pinned reading is hidden or a like is taken back', async () => {
    const uploader = await person()
    const [ada, bea, cai, dev] = [await person(), await person(), await person(), await person()]
    const shown = await picture(uploader)
    const first = await readingBy(ada, shown, `now() - interval '1 hour'`)
    const second = await readingBy(bea, shown)
    for (const liker of [cai, dev]) {
      await likeBy(liker, first)
      await likeBy(liker, second)
    }
    expect((await pictureState(shown))?.pinned_reading_id).toBe(first)
    await owner.query(`update public.readings set status = 'hidden' where id = $1`, [first])
    expect((await pictureState(shown))?.pinned_reading_id).toBe(second)
    await owner.query('delete from public.reading_likes where reading_id = $1 and user_id = $2', [second, dev.userId])
    expect((await pictureState(shown))?.pinned_reading_id).toBeNull()
  })
})

describe('deleting your own reading', () => {
  const remove = (reading: string) => call(sql`select private.delete_my_reading(${reading}) as answer`)
  const undo = (reading: string) => call(sql`select private.undo_delete_my_reading(${reading}) as answer`)
  const purge = async () => (await owner.query<{ n: number }>('select private.purge_deleted_readings() as n')).rows[0]?.n

  it('takes it out of every view and count at once, and Undo brings it back with its likes', async () => {
    const uploader = await person()
    const [ada, bea, cai] = [await person(), await person(), await person()]
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    await likeBy(bea, reading)
    await likeBy(cai, reading)
    expect(await pictureState(shown)).toEqual({ reading_count: 1, pinned_reading_id: reading })
    expect(await db.asUser(ada, remove(reading))).toBe(true)
    expect(await pictureState(shown)).toEqual({ reading_count: 0, pinned_reading_id: null })
    const look = (tx: Transaction) => tx.query(sql`select id from public.readings where id = ${reading}`)
    expect(await db.asAnonCached(look)).toEqual([])
    expect(await db.asUser(ada, look)).toEqual([])
    expect(await db.asUser(ada, undo(reading))).toBe(true)
    expect(await readingState(reading)).toEqual({ status: 'live', like_count: 2 })
    expect(await pictureState(shown)).toEqual({ reading_count: 1, pinned_reading_id: reading })
  })

  it('is final once Undo has run out: the clean-up erases it and its likes', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    await likeBy(bea, reading)
    expect(await db.asUser(ada, remove(reading))).toBe(true)
    await owner.query(`update public.readings set deleted_at = now() - interval '11 seconds' where id = $1`, [reading])
    expect(await db.asUser(ada, undo(reading))).toBe(false)
    expect(await purge()).toBeGreaterThanOrEqual(1)
    expect(await readingState(reading)).toBeUndefined()
    const likes = await owner.query('select 1 from public.reading_likes where reading_id = $1', [reading])
    expect(likes.rows).toEqual([])
  })

  it('answers the same on a held picture, where the clean-up keeps it for moderators', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const held = await picture(uploader, { legalHold: true })
    const reading = await readingBy(ada, held)
    await likeBy(bea, reading)
    expect(await db.asUser(ada, remove(reading))).toBe(true)
    await owner.query(`update public.readings set deleted_at = now() - interval '1 minute' where id = $1`, [reading])
    await purge()
    expect(await readingState(reading)).toMatchObject({ status: 'deleted' })
    const look = (tx: Transaction) => tx.query(sql`select id from public.readings where id = ${reading}`)
    expect(await db.asUser(ada, look)).toEqual([])
    // Nor can the person who liked it tell: their like is out of sight, and taking it back does nothing.
    const myLike = (tx: Transaction) => tx.query(sql`select reading_id from public.reading_likes where reading_id = ${reading}`)
    expect(await db.asUser(bea, myLike)).toEqual([])
    const unlike = (tx: Transaction) =>
      tx.query(sql`delete from public.reading_likes where reading_id = ${reading} returning reading_id`)
    expect(await db.asUser(bea, unlike)).toEqual([])
    expect(await db.asUser(await person({ role: 'moderator', twoFactor: true }), look)).toHaveLength(1)
    expect(await errorCodeOf(owner.query('delete from public.readings where id = $1', [reading]))).toBe('55000')
  })

  it('can\'t delete or bring back someone else\'s reading, and needs an active account', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    expect(await db.asUser(bea, remove(reading))).toBe(false)
    await db.asUser(ada, remove(reading))
    expect(await db.asUser(bea, undo(reading))).toBe(false)
    expect(await errorCodeOf(db.asAnonAction(remove(reading)))).toBe(permissionDenied)
    const suspended = await person({ status: 'suspended' })
    expect(await errorCodeOf(db.asUser(suspended, remove(reading)))).toBe(permissionDenied)
  })
})

describe('saves', () => {
  const save = (image: string) => (tx: Transaction) => tx.query(sql`insert into public.saves (image_id) values (${image})`)
  const myField = (tx: Transaction) => tx.query<{ image_id: string }>(sql`select image_id from public.saves order by created_at desc`)

  it('are private: only the person who saved sees them, moderators included', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    await db.asUser(ada, save(shown))
    expect(await db.asUser(ada, myField)).toEqual([{ image_id: shown }])
    expect(await db.asUser(bea, myField)).toEqual([])
    expect(await db.asUser(await person({ role: 'moderator', twoFactor: true }), myField)).toEqual([])
    expect(await errorCodeOf(db.asAnonCached(myField))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, save(shown)))).toBe('23505')
  })

  it('follow visibility: a hidden picture leaves My field and comes back when restored', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    await db.asUser(ada, save(shown))
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [shown])
    expect(await db.asUser(ada, myField)).toEqual([])
    expect(await errorCodeOf(db.asUser(ada, save(shown)))).toBe(permissionDenied)
    await owner.query(`update public.images set status = 'live' where id = $1`, [shown])
    expect(await db.asUser(ada, myField)).toEqual([{ image_id: shown }])
  })

  it('can be taken back, and nobody can save for someone else', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    await db.asUser(ada, save(shown))
    await db.asUser(ada, (tx) => tx.query(sql`delete from public.saves where image_id = ${shown}`))
    expect(await db.asUser(ada, myField)).toEqual([])
    const forOther = (tx: Transaction) => tx.query(sql`insert into public.saves (image_id, user_id) values (${shown}, ${bea.userId})`)
    expect(await errorCodeOf(db.asUser(ada, forOther))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(save(shown)))).toBe(permissionDenied)
  })
})

describe('Reading Mode draws', () => {
  type Draw = { first_image: string; second_image: string; from_library: boolean }
  const draw = (field: readonly string[], keep: string | null = null) => (tx: Transaction) =>
    tx
      .query<Draw>(sql`select first_image, second_image, from_library from private.draw_reading_pair(${field}::bigint[], ${keep}::bigint)`)
      .then((rows) => rows[0])
  const recordPair = (a: string, b: string, written: { label?: string; reading?: string }) => (tx: Transaction) =>
    tx.query(sql`
      insert into public.pair_events (image_a, image_b, image_label_id, reading_id)
      values (least(${a}::bigint, ${b}::bigint), greatest(${a}::bigint, ${b}::bigint), ${written.label ?? null}, ${written.reading ?? null})`)

  // An open field with `size` live pictures, and `hidden` more that are hidden. It opens with three
  // pictures from three people; pictures added only to open it are hidden afterwards, and it stays open.
  async function field(size: number, uploader: TestPerson, options: { hidden?: number } = {}) {
    const live = []
    for (let i = 0; i < size; i += 1) live.push(await picture(uploader))
    const hidden = []
    for (let i = 0; i < Math.max(3 - size, 0) + (options.hidden ?? 0); i += 1) hidden.push(await picture(uploader))
    const label = await labelOn([...hidden, ...live], uploader, [await person(), await person()])
    await owner.query(`update public.images set status = 'hidden' where id = any($1::bigint[])`, [hidden])
    return { label, live, hidden }
  }

  it('draws two different pictures from the field, and saves the draw', async () => {
    const uploader = await person()
    const ada = await person()
    const { label, live } = await field(4, uploader)
    const drawn = await db.asUser(ada, draw([label]))
    expect(drawn?.from_library).toBe(false)
    expect(drawn?.first_image).not.toBe(drawn?.second_image)
    expect(live).toContain(drawn?.first_image)
    expect(live).toContain(drawn?.second_image)
    const saved = await owner.query('select label_ids from public.reading_mode_draws where user_id = $1', [ada.userId])
    expect(saved.rows).toEqual([{ label_ids: [label] }])
  })

  it('never draws a picture that isn\'t live and public', async () => {
    const uploader = await person()
    const ada = await person()
    const { label, live, hidden } = await field(2, uploader, { hidden: 3 })
    for (let i = 0; i < 25; i += 1) {
      const drawn = await db.asUser(ada, draw([label]))
      expect(live).toContain(drawn?.first_image)
      expect(live).toContain(drawn?.second_image)
      expect(hidden).not.toContain(drawn?.first_image)
    }
  })

  it('draws only from open fields: a label on pictures of someone\'s choosing gives the library', async () => {
    const uploader = await person()
    const ada = await person()
    const chosen = [await picture(uploader), await picture(uploader), await picture(uploader)]
    const label = await labelOn(chosen, ada)
    const drawn = await db.asUser(ada, draw([label]))
    expect(drawn?.from_library).toBe(true)
  })

  it('falls back to the library when the field has too few pictures, and says so', async () => {
    const uploader = await person()
    const ada = await person()
    const { label } = await field(1, uploader)
    const drawn = await db.asUser(ada, draw([label]))
    expect(drawn?.from_library).toBe(true)
  })

  it('swaps one side on Skip, keeping a picture drawn for you and avoiding the ones you just saw', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const { label, live } = await field(4, uploader)
    const first = await db.asUser(ada, draw([label]))
    const skipped = await db.asUser(ada, draw([label], first!.first_image))
    expect(skipped?.first_image).toBe(first?.first_image)
    expect([first?.first_image, first?.second_image]).not.toContain(skipped?.second_image)
    expect(live).toContain(skipped?.second_image)
    expect(await errorCodeOf(db.asUser(bea, draw([label], first!.first_image)))).toBe('22023')
  })

  it('is refused to a visitor', async () => {
    expect(await errorCodeOf(db.asAnonAction(draw([])))).toBe(permissionDenied)
  })

  it('counts for pairs only from the library or a field of at least pair_min_field_pictures', async () => {
    const uploader = await person()
    const ada = await person()
    const small = await field(2, uploader)
    const drawn = (await db.asUser(ada, draw([small.label])))!
    expect(drawn.from_library).toBe(false)
    const [written] = await db.asUser(ada, write(drawn.first_image, 'In a small field.'))
    expect(await errorCodeOf(db.asUser(ada, recordPair(drawn.first_image, drawn.second_image, { reading: written!.id })))).toBe(
      permissionDenied,
    )
    const saved = await owner.query('select counts_for_pairs from public.reading_mode_draws where user_id = $1', [ada.userId])
    expect(saved.rows).toEqual([{ counts_for_pairs: false }])
    const fromLibrary = (await db.asUser(ada, draw([])))!
    const [onLibrary] = await db.asUser(ada, write(fromLibrary.first_image, 'From the library.'))
    await db.asUser(ada, recordPair(fromLibrary.first_image, fromLibrary.second_image, { reading: onLibrary!.id }))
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

  type Draw = { first_image: string; second_image: string; from_library: boolean }
  const draw = (field: readonly string[], keep: string | null = null) => (tx: Transaction) =>
    tx
      .query<Draw>(sql`select first_image, second_image, from_library from private.draw_reading_pair(${field}::bigint[], ${keep}::bigint)`)
      .then((rows) => rows[0])
  const recordPair = (a: string, b: string, written: { label?: string; reading?: string }) => (tx: Transaction) =>
    tx.query(sql`
      insert into public.pair_events (image_a, image_b, image_label_id, reading_id)
      values (least(${a}::bigint, ${b}::bigint), greatest(${a}::bigint, ${b}::bigint), ${written.label ?? null}, ${written.reading ?? null})`)
  async function field(size: number, uploader: TestPerson) {
    const live = []
    for (let i = 0; i < size; i += 1) live.push(await picture(uploader))
    // Two pictures given the label by two other people open it (3 people), then are hidden.
    const openers = [await picture(uploader), await picture(uploader)]
    const label = await labelOn([...openers, ...live], uploader, [await person(), await person()])
    await owner.query(`update public.images set status = 'hidden' where id = any($1::bigint[])`, [openers])
    return { label, live }
  }

  it('records a pair only when it was drawn for you within the hour, with what you then wrote on it', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const { label, live } = await field(2, uploader)
    const before = await readingBy(ada, live[0]!, `now() - interval '1 minute'`)
    const drawn = (await db.asUser(ada, draw([label])))!
    const [mine] = await db.asUser(ada, write(drawn.first_image, 'Seen together.'))
    const [theirs] = await db.asUser(bea, write(drawn.first_image, 'Not drawn for me.'))
    expect(await errorCodeOf(db.asUser(ada, recordPair(drawn.first_image, drawn.second_image, { reading: before })))).toBe(
      permissionDenied,
    )
    expect(await errorCodeOf(db.asUser(ada, recordPair(drawn.first_image, drawn.second_image, { reading: theirs!.id })))).toBe(
      permissionDenied,
    )
    expect(await errorCodeOf(db.asUser(bea, recordPair(drawn.first_image, drawn.second_image, { reading: theirs!.id })))).toBe(
      permissionDenied,
    )
    await db.asUser(ada, recordPair(drawn.first_image, drawn.second_image, { reading: mine!.id }))
    await owner.query(`update public.reading_mode_draws set created_at = now() - interval '61 minutes' where user_id = $1`, [ada.userId])
    const [late] = await db.asUser(ada, write(drawn.second_image, 'Too late.'))
    expect(await errorCodeOf(db.asUser(ada, recordPair(drawn.first_image, drawn.second_image, { reading: late!.id })))).toBe(
      permissionDenied,
    )
  })

  it('count different writers, leaving out uploaders, and only while both pictures and the writing are live', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const { label, live } = await field(2, uploader)
    const [a, b] = [live[0]!, live[1]!].sort((x, y) => Number(x) - Number(y)) as [string, string]
    const writeAndPair = async (writer: TestPerson) => {
      await db.asUser(writer, draw([label]))
      const [written] = await db.asUser(writer, write(a, 'Paired.'))
      await db.asUser(writer, recordPair(a, b, { reading: written!.id }))
      return written!.id
    }
    const pairCount = async () => {
      const rows = await db.asAnonCached((tx) =>
        tx.query<{ writers: number }>(sql`select writers from public.pairs where image_a = ${a} and image_b = ${b}`),
      )
      return rows[0]?.writers ?? 0
    }
    const adaFirst = await writeAndPair(ada)
    await writeAndPair(ada)
    expect(await pairCount()).toBe(1)
    await writeAndPair(bea)
    await writeAndPair(uploader)
    expect(await pairCount()).toBe(2)
    await owner.query(`update public.readings set status = 'hidden' where author_id = $1`, [bea.userId])
    expect(await pairCount()).toBe(1)
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [b])
    expect(await pairCount()).toBe(0)
    await owner.query(`update public.images set status = 'live' where id = $1`, [b])
    await owner.query('delete from public.readings where author_id = $1', [ada.userId])
    expect(await owner.query('select 1 from public.pair_events where reading_id = $1', [adaFirst]).then((r) => r.rows)).toEqual([])
    expect(await pairCount()).toBe(0)
  })
})

describe('Most Readings', () => {
  it('counts the different people with a live reading on a picture, leaving out its uploader', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    for (let i = 0; i < 3; i += 1) await readingBy(ada, shown)
    await readingBy(bea, shown)
    await readingBy(uploader, shown)
    const readers = (tx: Transaction) =>
      tx.query<{ readers: number }>(sql`select readers from public.picture_readers where image_id = ${shown}`)
    expect(await db.asAnonCached(readers)).toEqual([{ readers: 2 }])
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [shown])
    expect(await db.asAnonCached(readers)).toEqual([])
  })
})

describe('the seeded readings', () => {
  it('are there, with their likes, and pinned on pictures 1, 3 and 9', async () => {
    const rows = await db.asAnonCached((tx) =>
      tx.query<{ id: string; like_count: number }>(sql`select id, like_count from public.readings where id between 1 and 8 order by id`),
    )
    expect(rows.map((row) => row.like_count)).toEqual([4, 0, 2, 0, 2, 1, 3, 0])
    const pins = await db.asAnonCached((tx) =>
      tx.query<{ id: string; pinned_reading_id: string | null }>(
        sql`select id, pinned_reading_id from public.images where id in (1, 3, 7, 9) order by id`,
      ),
    )
    expect(pins.map((row) => row.pinned_reading_id)).toEqual(['1', '3', null, '7'])
  })
})

// Deleting your own picture (pull request 21), against the local Supabase: only your own live
// picture; erased at once with everything on it, other people's work included; its files queued for
// deletion and its cached answers cleared; no hash blocked; kept, hidden, while a hold or an open flag
// keeps it, with the same answer, and erased by the clean-up once nothing does; and the operators
// can't restore it.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, sql, type Database } from '../../src/server/db/database.js'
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
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 4 })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await removePictures(owner, pictures)
  await owner.query('delete from public.image_labels where label_id = any($1::bigint[])', [labelIds])
  await owner.query('delete from public.labels where id = any($1::bigint[])', [labelIds])
  await removePeople(owner, people)
  // What these tests queued counts as dealt with, for the files that run after this one.
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

async function person(): Promise<TestPerson> {
  const made = await addPerson(owner)
  people.push(made)
  return made
}

// The last job queued when each test picture was ready, so its tests see only what came after.
const readyAt = new Map<string, string>()

async function picture(uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  await owner.query(
    `update public.outbox set status = 'done', done_at = now(), leased_until = null
     where status = 'pending' and (payload ->> 'image_id' = $1 or payload -> 'tags' ? ('image:' || $1))`,
    [id],
  )
  const { rows } = await owner.query<{ last: string }>('select coalesce(max(id), 0) as last from public.outbox')
  readyAt.set(id, rows[0]!.last)
  return id
}

async function label(): Promise<string> {
  const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [
    `d${randomBytes(4).toString('hex')}`,
  ])
  labelIds.push(rows[0]!.id)
  return rows[0]!.id
}

async function link(image: string, labelId: string, by: TestPerson): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
     values ($1, $2, $3, 'as typed', 2, 'image') returning id`,
    [image, labelId, by.userId],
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

async function flag(by: TestPerson, type: 'image' | 'image_label', id: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.reports (target_type, target_id, reporter_id, reason) values ($1, $2, $3, 'Look at this.') returning id`,
    [type, id, by.userId],
  )
  return rows[0]!.id
}

const deleteMine = (who: TestPerson, image: string) =>
  db.asUser(who, async (tx) => {
    const [row] = await tx.query<{ deleted: boolean }>(sql`select private.delete_my_picture(${image}::bigint) as deleted`)
    return row?.deleted
  })

async function stateOf(image: string) {
  const { rows } = await owner.query<{ status: string; author_deleted: boolean }>(
    'select status, author_deleted_at is not null as author_deleted from public.images where id = $1',
    [image],
  )
  return rows[0] ?? null
}

async function count(query: string, values: readonly unknown[]): Promise<number> {
  const { rows } = await owner.query<{ n: string }>(query, [...values])
  return Number(rows[0]!.n)
}

// The jobs queued for a picture since it was made.
async function jobs(image: string) {
  const { rows } = await owner.query<{ kind: string; payload: { keys?: string[]; tags?: string[] } }>(
    `select kind, payload from public.outbox
     where (payload ->> 'image_id' = $1 or payload -> 'tags' ? ('image:' || $1)) and id > $2
     order by id`,
    [image, readyAt.get(image) ?? '0'],
  )
  return rows
}

const cleanUp = async () => {
  const { rows } = await owner.query<{ pictures_erased: number }>('select pictures_erased from private.run_cleanups()')
  return rows[0]!.pictures_erased
}

const op = async (call: string, values: readonly unknown[]) => {
  const { rows } = await owner.query<{ answer: string }>(`select ${call} as answer`, [...values])
  return rows[0]!.answer
}

describe('deleting your own picture', () => {
  it('erases it at once, with everything on it, other people\'s work included', async () => {
    const uploader = await person()
    const other = await person()
    const image = await picture(uploader)
    const elsewhere = await picture(other)
    const mine = await label()
    const theirs = await label()
    await link(image, mine, uploader)
    const theirLink = await link(image, theirs, other)
    await link(elsewhere, theirs, other)
    const reading = await readingBy(other, image)
    await owner.query('insert into public.reading_likes (reading_id, user_id) values ($1, $2)', [reading, (await person()).userId])
    await owner.query('insert into public.saves (image_id, user_id) values ($1, $2)', [image, other.userId])
    const [a, b] = [image, elsewhere].sort((x, y) => Number(x) - Number(y))
    await owner.query('insert into public.pair_events (image_a, image_b, written_by, image_label_id) values ($1, $2, $3, $4)', [
      a,
      b,
      other.userId,
      theirLink,
    ])
    const { rows: files } = await owner.query<{ key: string }>('select key from public.image_files where image_id = $1', [image])

    expect(await deleteMine(uploader, image)).toBe(true)

    expect(await stateOf(image)).toBeNull()
    expect(await count('select count(*) as n from public.image_files where image_id = $1', [image])).toBe(0)
    expect(await count('select count(*) as n from public.image_labels where image_id = $1', [image])).toBe(0)
    expect(await count('select count(*) as n from public.readings where image_id = $1', [image])).toBe(0)
    expect(await count('select count(*) as n from public.reading_likes where reading_id = $1', [reading])).toBe(0)
    expect(await count('select count(*) as n from public.saves where image_id = $1', [image])).toBe(0)
    expect(await count('select count(*) as n from public.pair_events where image_label_id = $1', [theirLink])).toBe(0)
    // The label someone else gave counts one picture fewer.
    expect(await count('select image_count as n from public.labels where id = $1', [theirs])).toBe(1)
    // Its files are queued for deletion, its cached answers for clearing, and its erasure recorded.
    const queued = await jobs(image)
    expect(queued.filter((job) => job.kind === 'delete_files').flatMap((job) => job.payload.keys)).toEqual(files.map((file) => file.key))
    expect(queued.some((job) => job.kind === 'delete_cached' && job.payload.tags?.includes(`image:${image}`))).toBe(true)
    expect(
      await count(`select count(*) as n from public.visibility_events where target_type = 'image' and target_id = $1 and kind = 'erased'`, [image]),
    ).toBe(1)
    // No hash is blocked: the file can be uploaded again.
    expect(await count('select count(*) as n from public.blocked_hashes where image_id = $1', [image])).toBe(0)
  })

  it('counts as a deletion, even when there\'s nothing to delete', async () => {
    const uploader = await person()
    expect(await deleteMine(uploader, '999999999')).toBe(false)
    await deleteMine(uploader, await picture(uploader))
    expect(await count(`select coalesce(sum(n), 0) as n from public.rate_limits where user_id = $1 and action = 'delete'`, [uploader.userId])).toBe(2)
  })

  it('answers no for someone else\'s picture, a hidden one, a draft and one that isn\'t there, and changes nothing', async () => {
    const uploader = await person()
    const other = await person()
    const theirs = await picture(other)
    const hidden = await picture(uploader, { status: 'hidden' })
    const draft = await picture(uploader, { status: 'processing' })
    for (const image of [theirs, hidden, draft, '999999998']) expect(await deleteMine(uploader, image)).toBe(false)
    expect(await stateOf(theirs)).toEqual({ status: 'live', author_deleted: false })
    expect(await stateOf(hidden)).toEqual({ status: 'hidden', author_deleted: false })
    expect(await stateOf(draft)).toEqual({ status: 'processing', author_deleted: false })
  })

  it('is refused to anyone not signed in, and to a session that has ended', async () => {
    const uploader = await person()
    const image = await picture(uploader)
    const call = sql`select private.delete_my_picture(${image}::bigint)`
    expect(await errorCodeOf(db.asAnonAction((tx) => tx.query(call)))).toBe(permissionDenied)
    const ended = await addPerson(owner, { sessionRanOut: true })
    people.push(ended)
    expect(await errorCodeOf(db.asUser(ended, (tx) => tx.query(call)))).toBe(permissionDenied)
    expect(await stateOf(image)).toEqual({ status: 'live', author_deleted: false })
  })
})

describe('a deleted picture that something keeps', () => {
  it('is hidden under a legal hold, with the same answer, and erased once the hold is lifted', async () => {
    const uploader = await person()
    const image = await picture(uploader, { legalHold: true })
    expect(await deleteMine(uploader, image)).toBe(true)
    expect(await stateOf(image)).toEqual({ status: 'hidden', author_deleted: true })
    // Out of everyone's sight, the uploader's too.
    const seen = await db.asUser(uploader, (tx) => tx.query(sql`select id from public.images where id = ${image}::bigint`))
    expect(seen).toEqual([])
    expect((await jobs(image)).map((job) => job.kind)).toContain('hide_files')

    await cleanUp()
    expect(await stateOf(image)).toEqual({ status: 'hidden', author_deleted: true })
    await op('ops.set_legal_hold($1, false, $2, $3)', [image, 'Settled.', 'sahor'])
    expect(await cleanUp()).toBeGreaterThanOrEqual(1)
    expect(await stateOf(image)).toBeNull()
  })

  it('is kept while a flag on it, or on one of its labels, is open, and erased once they\'re closed', async () => {
    const uploader = await person()
    const flagger = await person()
    const flaggedPicture = await picture(uploader)
    const flaggedLabel = await picture(uploader)
    const pictureFlag = await flag(flagger, 'image', flaggedPicture)
    const labelFlag = await flag(flagger, 'image_label', await link(flaggedLabel, await label(), flagger))

    expect(await deleteMine(uploader, flaggedPicture)).toBe(true)
    expect(await deleteMine(uploader, flaggedLabel)).toBe(true)
    await cleanUp()
    expect(await stateOf(flaggedPicture)).toEqual({ status: 'hidden', author_deleted: true })
    expect(await stateOf(flaggedLabel)).toEqual({ status: 'hidden', author_deleted: true })

    await op('ops.close_flag($1, $2, $3, $4)', [pictureFlag, 'dismissed', 'Nothing wrong.', 'justin'])
    await op('ops.close_flag($1, $2, $3, $4)', [labelFlag, 'dismissed', 'Nothing wrong.', 'justin'])
    expect(await cleanUp()).toBeGreaterThanOrEqual(2)
    expect(await stateOf(flaggedPicture)).toBeNull()
    expect(await stateOf(flaggedLabel)).toBeNull()
  })

  it('can\'t be restored by the operators, but can still be removed', async () => {
    const uploader = await person()
    const flagger = await person()
    const image = await picture(uploader)
    await flag(flagger, 'image', image)
    await deleteMine(uploader, image)
    expect(await errorCodeOf(op('ops.restore_picture($1, $2, $3)', [image, 'Mistake.', 'sahor']))).toBe('22023')
    expect(await stateOf(image)).toEqual({ status: 'hidden', author_deleted: true })
    expect(await op('ops.remove_picture($1, $2, $3, $4)', [image, 'copyright', 'A notice.', 'sahor'])).toMatch(/^Removed/)
  })

  it('stays while quarantined', async () => {
    const uploader = await person()
    const image = await picture(uploader, { legalHold: true })
    await deleteMine(uploader, image)
    await op('ops.quarantine_picture($1, $2, $3)', [image, 'A child-safety match.', 'sahor'])
    await owner.query('update public.images set legal_hold = false where id = $1', [image])
    await cleanUp()
    expect(await stateOf(image)).toEqual({ status: 'quarantined', author_deleted: true })
  })
})

describe('deleting a picture while someone adds a label to it', () => {
  it('doesn\'t deadlock: whoever comes second waits, then finds it gone or erases the new label too', async () => {
    const uploader = await person()
    const adder = await person()
    for (const deleteFirst of [true, false]) {
      const image = await picture(uploader)
      const added = await label()
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const addLabel = (wait: boolean) =>
        db.asUser(adder, async (tx) => {
          await tx.query(
            sql`insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
                values (${image}::bigint, ${added}::bigint, 'as typed', 2, 'image')`,
          )
          if (wait) await held
        })
      const deletePicture = (wait: boolean) =>
        db.asUser(uploader, async (tx) => {
          const [row] = await tx.query<{ deleted: boolean }>(sql`select private.delete_my_picture(${image}::bigint) as deleted`)
          if (wait) await held
          return row?.deleted
        })

      if (deleteFirst) {
        const deleting = deletePicture(true)
        await new Promise((resolve) => setTimeout(resolve, 200))
        const adding = errorCodeOf(addLabel(false))
        await new Promise((resolve) => setTimeout(resolve, 200))
        release()
        expect(await deleting).toBe(true)
        // The picture it pointed at is gone.
        expect(await adding).toBe('23503')
      } else {
        const adding = addLabel(true)
        await new Promise((resolve) => setTimeout(resolve, 200))
        const deleting = deletePicture(false)
        await new Promise((resolve) => setTimeout(resolve, 200))
        release()
        await adding
        expect(await deleting).toBe(true)
      }
      expect(await stateOf(image)).toBeNull()
      expect(await count('select image_count as n from public.labels where id = $1', [added])).toBe(0)
    }
  })
})

describe('deleting a picture while someone flags it', () => {
  it('never loses the flag: a flag that comes second finds it gone, a delete that comes second keeps it', async () => {
    const uploader = await person()
    const flagger = await person()
    for (const target of ['image', 'image_label'] as const) {
      for (const deleteFirst of [true, false]) {
        const image = await picture(uploader)
        const flagged = target === 'image' ? image : await link(image, await label(), uploader)
        let release!: () => void
        const held = new Promise<void>((resolve) => {
          release = resolve
        })
        const flagIt = (wait: boolean) =>
          db.asUser(flagger, async (tx) => {
            await tx.query(
              sql`insert into public.reports (target_type, target_id, reason) values (${target}, ${flagged}::bigint, 'Look at this.')`,
            )
            if (wait) await held
          })
        const deletePicture = (wait: boolean) =>
          db.asUser(uploader, async (tx) => {
            const [row] = await tx.query<{ deleted: boolean }>(sql`select private.delete_my_picture(${image}::bigint) as deleted`)
            if (wait) await held
            return row?.deleted
          })
        const flags = () =>
          count('select count(*) as n from public.reports where target_type = $1 and target_id = $2', [target, flagged])

        if (deleteFirst) {
          const deleting = deletePicture(true)
          await new Promise((resolve) => setTimeout(resolve, 200))
          const flagging = errorCodeOf(flagIt(false))
          await new Promise((resolve) => setTimeout(resolve, 200))
          // The flag waits for the delete, rather than being saved against a picture about to go.
          expect(await flags()).toBe(0)
          release()
          expect(await deleting).toBe(true)
          // Refused as a flag on anything that can't be seen is.
          expect(await flagging).toBe(permissionDenied)
          expect(await stateOf(image)).toBeNull()
          expect(await flags()).toBe(0)
        } else {
          const flagging = flagIt(true)
          await new Promise((resolve) => setTimeout(resolve, 200))
          const deleting = deletePicture(false)
          await new Promise((resolve) => setTimeout(resolve, 200))
          release()
          await flagging
          // Same answer for the uploader; the flag keeps the picture, hidden, for the operators.
          expect(await deleting).toBe(true)
          expect(await stateOf(image)).toEqual({ status: 'hidden', author_deleted: true })
          expect(await flags()).toBe(1)
          await owner.query(
            `update public.reports set status = 'dismissed', closed_at = now() where target_type = $1 and target_id = $2`,
            [target, flagged],
          )
          await cleanUp()
          expect(await stateOf(image)).toBeNull()
        }
      }
    }
  })
})

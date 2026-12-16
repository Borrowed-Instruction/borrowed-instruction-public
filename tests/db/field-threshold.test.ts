// Pull request 24, against the local Supabase: a field opens once 3 people have given its label, and
// only the operators read the numbers; ops.set_field_threshold changes the number of people, logged,
// opens at once every waiting field the new number lets open, never closes an open one, and no app
// role can run it.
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
  type TestPerson,
} from './helpers.js'

let owner: pg.Client
let db: Database
const people: TestPerson[] = []
const pictures: string[] = []
const labelIds: string[] = []
const prefix = `threshold${randomBytes(3).toString('hex')}`

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 2 })
})

afterAll(async () => {
  // Whatever a test did, the next files find the number as the migration left it.
  await owner?.query(`update public.settings set value = '3'::jsonb where key = 'field_opens_at_people'`)
  await db?.close()
  await closeBiAppLogin(owner)
  await removePictures(owner, pictures)
  await owner.query('delete from public.image_labels where label_id = any($1::bigint[])', [labelIds])
  await owner.query('delete from public.labels where id = any($1::bigint[])', [labelIds])
  await removePeople(owner, people)
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

async function person(): Promise<TestPerson> {
  const made = await addPerson(owner)
  people.push(made)
  return made
}

async function picture(uploader: TestPerson): Promise<string> {
  const id = await addPicture(owner, uploader)
  pictures.push(id)
  return id
}

/** A new label, given to one new picture by each of `givers`. */
async function labelGivenBy(name: string, givers: TestPerson[]): Promise<string> {
  const text = `${prefix}${name}`
  const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [text])
  const id = rows[0]!.id
  labelIds.push(id)
  for (const giver of givers) {
    await owner.query(
      `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
       values ($1, $2, $3, $4, 2, 'image')`,
      [await picture(giver), id, giver.userId, text],
    )
  }
  return id
}

const isOpen = async (label: string) =>
  (await owner.query<{ open: boolean }>('select opened_at is not null as open from public.labels where id = $1', [label])).rows[0]!.open

const peopleSetting = async () =>
  Number((await owner.query<{ value: unknown }>(`select value from public.settings where key = 'field_opens_at_people'`)).rows[0]!.value)

const setThreshold = async (people: number, reason = 'testing', operator = 'sahor') =>
  (await owner.query<{ said: string }>('select ops.set_field_threshold($1, $2, $3) as said', [people, reason, operator])).rows[0]!.said

describe('when a field opens (Sahor, 2026-12-13)', () => {
  it('opens once 3 people have given a label, never 2', async () => {
    expect(await peopleSetting()).toBe(3)
    const [ada, ben, cy] = [await person(), await person(), await person()]
    // Three pictures from two people opened a field before 24; now it waits.
    const two = await labelGivenBy('two', [ada, ben, ben])
    expect(await isOpen(two)).toBe(false)
    const three = await labelGivenBy('three', [ada, ben, cy])
    expect(await isOpen(three)).toBe(true)
  })

  it('still counts 3 when signed-in people add the label, though they can\'t read the number', async () => {
    const [ada, ben, cy] = [await person(), await person(), await person()]
    const text = `${prefix}asusers`
    const { rows } = await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [text])
    const label = rows[0]!.id
    labelIds.push(label)
    // As the label route does: each person adds it, as themselves.
    const add = (who: TestPerson, image: string) =>
      db.asUser(who, (tx) =>
        tx.query(sql`
          insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
          values (${image}::bigint, ${label}::bigint, ${text}, 2, 'image')`),
      )
    await add(ada, await picture(ada))
    await add(ada, await picture(ada))
    await add(ben, await picture(ben))
    // Three pictures from two people: the old rule, and what a missing number would fall back to.
    expect(await isOpen(label)).toBe(false)
    await add(cy, await picture(cy))
    expect(await isOpen(label)).toBe(true)
  })

  it('keeps both numbers from everyone but the operators', async () => {
    const { rows } = await owner.query<{ key: string; is_public: boolean }>(
      `select key, is_public from public.settings where key in ('field_opens_at_images', 'field_opens_at_people') order by key`,
    )
    expect(rows).toEqual([
      { key: 'field_opens_at_images', is_public: false },
      { key: 'field_opens_at_people', is_public: false },
    ])
    const ada = await person()
    const asked = sql`select key from public.settings where key like 'field_opens_at_%'`
    expect(await db.asAnonCached((tx) => tx.query(asked))).toEqual([])
    expect(await db.asUser(ada, (tx) => tx.query(asked))).toEqual([])
  })
})

describe('ops.set_field_threshold', () => {
  it('lowered, opens every waiting field that now has enough, logs it and clears the cached lists', async () => {
    const [ada, ben] = [await person(), await person()]
    // Three pictures from two people: enough once two people are.
    const waiting = await labelGivenBy('lowered', [ada, ben, ben])
    const alone = await labelGivenBy('alone', [ada])
    expect(await isOpen(waiting)).toBe(false)
    const lastJob = (await owner.query<{ id: string }>('select coalesce(max(id), 0) as id from public.outbox')).rows[0]!.id

    const said = await setThreshold(2, 'more fields while the library is small')
    expect(said).toMatch(/^A field now opens once 2 people have given its label, on at least 3 pictures \(it was 3 people\)\. [1-9][0-9]* waiting fields? opened\.$/)
    expect(await peopleSetting()).toBe(2)
    expect(await isOpen(waiting)).toBe(true)
    expect(await isOpen(alone)).toBe(false)

    const { rows: logged } = await owner.query(
      `select operator, action, target_type, target_id, reason from public.moderation_log order by id desc limit 1`,
    )
    expect(logged).toEqual([
      { operator: 'sahor', action: 'set_field_threshold', target_type: 'setting', target_id: '2', reason: 'more fields while the library is small' },
    ])
    const { rows: queued } = await owner.query<{ payload: { tags: string[] } }>(
      `select payload from public.outbox where id > $1 and kind = 'delete_cached'`,
      [lastJob],
    )
    expect(queued.map((job) => job.payload.tags)).toContainEqual(['labels', 'home', 'field'])
  })

  it('raised, closes no field that is open, and opens nothing', async () => {
    const [ada, ben, cy] = [await person(), await person(), await person()]
    const open = await labelGivenBy('stays', [ada, ben, cy])
    expect(await isOpen(open)).toBe(true)
    const lastJob = (await owner.query<{ id: string }>('select coalesce(max(id), 0) as id from public.outbox')).rows[0]!.id
    expect(await setThreshold(5)).toMatch(/^A field now opens once 5 people have given its label, on at least 3 pictures \(it was \d+ people\)\. 0 waiting fields opened\.$/)
    expect(await isOpen(open)).toBe(true)
    const { rows } = await owner.query(`select id from public.outbox where id > $1 and kind = 'delete_cached'`, [lastJob])
    expect(rows).toEqual([])
    await setThreshold(3)
  })

  it('refuses a number out of range, an unknown operator or no reason, and changes nothing', async () => {
    const before = await peopleSetting()
    const logged = (await owner.query<{ n: string }>('select count(*) as n from public.moderation_log')).rows[0]!.n
    for (const attempt of [
      setThreshold(0),
      setThreshold(101),
      owner.query('select ops.set_field_threshold(null, $1, $2)', ['testing', 'sahor']),
      setThreshold(2, 'testing', 'mallory'),
      setThreshold(2, '   '),
    ]) {
      expect(await errorCodeOf(attempt)).toBe('22023')
    }
    expect(await peopleSetting()).toBe(before)
    expect((await owner.query<{ n: string }>('select count(*) as n from public.moderation_log')).rows[0]!.n).toBe(logged)
  })

  it('is refused to every app role', async () => {
    const ada = await person()
    const call = sql`select ops.set_field_threshold(1, 'testing', 'sahor')`
    expect(await errorCodeOf(db.asAnonAction((tx) => tx.query(call)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(call)))).toBe(permissionDenied)
    expect(await peopleSetting()).toBe(3)
  })
})

// Uploads, against the local Supabase: each step of an upload for each kind of caller, the limits,
// the duplicate check across the whole library, blocked files and the evidence they leave, going
// live whichever step comes second, the labels given with an upload, and the sweeper.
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
const hashes: string[] = []
// Every label these tests make starts with this, so they can be removed afterwards.
const prefix = `u${randomBytes(4).toString('hex')}`

beforeAll(async () => {
  owner = await connectAsOwner()
  // More connections than usual, so the parallel tests really run in parallel.
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 8 })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await removePictures(owner, pictures)
  await owner.query(`delete from public.image_labels where label_id in (select id from public.labels where text like $1)`, [`${prefix}%`])
  await owner.query('delete from public.label_aliases where alias like $1', [`${prefix}%`])
  await owner.query('update public.labels set merged_into = null, status = \'hidden\' where text like $1', [`${prefix}%`])
  await owner.query('delete from public.labels where text like $1', [`${prefix}%`])
  await owner.query('delete from public.blocked_hashes where id = any($1::bigint[])', [hashes])
  await owner.query('delete from public.upload_events where user_id = any($1::uuid[])', [people.map((p) => p.userId)])
  await removePeople(owner, people)
  // What these tests queued counts as dealt with, for the files that run after this one.
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

async function person(status?: string): Promise<TestPerson> {
  const made = await addPerson(owner)
  people.push(made)
  if (status !== undefined) {
    await owner.query(
      `update public.users set status = $2, deleted_at = case when $2 = 'deleted' then now() end where id = $1`,
      [made.userId, status],
    )
  }
  return made
}

async function picture(uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  return id
}

const randomBits = (length: number) => Array.from(randomBytes(length), (byte) => (byte & 1 ? '1' : '0')).join('')
const labelText = (name: string) => `${prefix}${name}`

// A setting changed for one test, and put back.
async function withSetting<T>(key: string, value: string, work: () => Promise<T>): Promise<T> {
  const { rows } = await owner.query<{ value: unknown }>('select value from public.settings where key = $1', [key])
  await owner.query('update public.settings set value = $2::jsonb where key = $1', [key, value])
  try {
    return await work()
  } finally {
    await owner.query('update public.settings set value = $2::jsonb where key = $1', [key, JSON.stringify(rows[0]!.value)])
  }
}

type Draft = { id: string; key: string }
type Label = { text: string; raw: string }
type Caption = {
  title?: string | null
  creator?: string | null
  year?: string | null
  location?: string | null
  unknown?: string[]
  link?: string | null
}

// The steps, each as the signed-in person the API would run it for.
async function start(who: TestPerson, type = 'image/jpeg'): Promise<Draft> {
  const [row] = await db.asUser(who, (tx) =>
    tx.query<{ upload_id: string; file_key: string }>(
      sql`select upload_id, file_key from private.start_upload(${type}, '203.0.113.7'::inet)`,
    ),
  )
  pictures.push(row!.upload_id)
  return { id: row!.upload_id, key: row!.file_key }
}

const check = async (who: TestPerson, id: string, phash = randomBits(64), pdq = randomBits(256)) =>
  (
    await db.asUser(who, (tx) =>
      tx.query<{ verdict: string; duplicate_of: string | null }>(
        sql`select verdict, duplicate_of from private.record_upload_check(${id}, ${phash}::bit(64), ${pdq}::bit(256))`,
      ),
    )
  )[0]!

type Saved = { state: string; duplicate_of: string | null }

const saveFiles = async (who: TestPerson, id: string, width = 1200, height = 900) =>
  (
    await db.asUser(who, (tx) =>
      tx.query<Saved>(sql`
        select state, duplicate_of
        from private.save_upload_files(${id}, 'image/jpeg', ${width}, ${height}, 345678, 1::smallint, '#aabbcc', 30::smallint)`),
    )
  )[0]!

const saveDetails = async (who: TestPerson, id: string, labels: Label[] = [], caption: Caption = {}) => {
  const filled = { title: 'Untitled', creator: 'Someone', year: '1999', location: 'Lagos', unknown: [], link: null, ...caption }
  const rows = await db.asUser(who, (tx) =>
    tx.query<Saved>(sql`
      select state, duplicate_of from private.save_upload_details(
        ${id}, ${filled.title}, ${filled.creator}, ${filled.year}, ${filled.location},
        ${filled.unknown}::text[], ${filled.link}, ${JSON.stringify(labels)}::jsonb, 1::smallint
      )`),
  )
  return rows[0]!
}

const abandon = (who: TestPerson, id: string, failed = false) =>
  db.asUser(who, (tx) => tx.query(sql`select private.abandon_upload(${id}, ${failed})`))

const myUpload = (who: TestPerson, id: string) =>
  db.asUser(who, (tx) =>
    tx.query<{ file_key: string; declared_type: string; checked: boolean; files_made: boolean; details_saved: boolean }>(
      sql`select file_key, declared_type, checked, files_made, details_saved from private.my_upload(${id})`,
    ),
  )

// A draft that has passed the duplicate check.
async function checkedDraft(who: TestPerson): Promise<Draft> {
  const draft = await start(who)
  expect((await check(who, draft.id)).verdict).toBe('none')
  return draft
}

const record = async (id: string) =>
  (
    await owner.query<{ outcome: string; blocked_hash_id: string | null; evidence_key: string | null; ip: string }>(
      'select outcome, blocked_hash_id, evidence_key, host(ip) as ip from public.upload_events where image_id = $1',
      [id],
    )
  ).rows[0]

const fileJobs = async (id: string) =>
  (
    await owner.query<{ kind: string; priority: number; keys: string[]; waits: boolean }>(
      `select kind, priority, payload -> 'keys' as keys, run_after > now() + interval '10 minutes' as waits from public.outbox
       where payload ->> 'image_id' = $1 and kind <> 'delete_cached' order by id`,
      [id],
    )
  ).rows

const pictureExists = async (id: string) => (await owner.query('select 1 from public.images where id = $1', [id])).rowCount === 1

async function blockedHash(reason: string, pdq = randomBits(256)): Promise<{ id: string; pdq: string }> {
  const { rows } = await owner.query<{ id: string }>(
    'insert into public.blocked_hashes (pdq, reason) values ($1::bit(256), $2) returning id',
    [pdq, reason],
  )
  hashes.push(rows[0]!.id)
  return { id: rows[0]!.id, pdq }
}

describe('starting an upload', () => {
  it('gives an active curator a draft picture only they can see, a random key, and a record of where from', async () => {
    const ada = await person()
    const other = await person()
    const draft = await start(ada, 'image/png')
    expect(draft.key).toMatch(/^[0-9a-f]{32}$/)
    const mine = sql`select id, status from public.images where id = ${draft.id}`
    expect(await db.asUser(ada, (tx) => tx.query(mine))).toEqual([{ id: draft.id, status: 'processing' }])
    expect(await db.asUser(other, (tx) => tx.query(mine))).toEqual([])
    expect(await db.asAnonCached((tx) => tx.query(mine))).toEqual([])
    expect(await record(draft.id)).toEqual({ outcome: 'started', blocked_hash_id: null, evidence_key: null, ip: '203.0.113.7' })
    expect(await myUpload(ada, draft.id)).toEqual([
      { file_key: draft.key, declared_type: 'image/png', checked: false, files_made: false, details_saved: false },
    ])
    expect((await start(ada)).key).not.toBe(draft.key)
  })

  it.each([['limited'], ['suspended'], ['deleted']])('is refused to a %s account', async (status) => {
    const who = await person(status)
    expect(await errorCodeOf(start(who))).toBe(permissionDenied)
  })

  it('is refused to a visitor, and no app role reads the drafts or the record of uploads', async () => {
    const ada = await person()
    await start(ada)
    expect(
      await errorCodeOf(db.asAnonAction((tx) => tx.query(sql`select upload_id from private.start_upload('image/jpeg', null)`))),
    ).toBe(permissionDenied)
    for (const query of [
      sql`select image_id from public.uploads`,
      sql`select image_id from public.upload_events`,
      sql`insert into public.uploads (image_id, key, declared_type) values (1, 'x', 'image/jpeg')`,
      sql`insert into public.images (uploaded_by) values (${ada.userId})`,
      sql`select private.publish_upload(1)`,
      sql`select private.expire_uploads()`,
      sql`select private.erase_upload(1, 'x', 'abandoned', null, false)`,
    ]) {
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
  })

  it('takes only the three kinds of picture: not AVIF (Sahor, 2026-11-17), nor GIF for now (Sahor, 2026-12-13)', async () => {
    const ada = await person()
    for (const type of ['image/gif', 'image/avif', 'image/svg+xml', 'image/heic', 'text/html', '']) {
      expect(await errorCodeOf(start(ada, type))).toBe('22023')
    }
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      await start(ada, type)
    }
  })

  it('is refused while uploads are paused', async () => {
    const ada = await person()
    await withSetting('uploads_enabled', 'false', async () => {
      expect(await errorCodeOf(start(ada))).toBe('BI503')
    })
    await start(ada)
  })

  it('allows five unfinished uploads at once, even when many start together', async () => {
    const ada = await person()
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => start(ada)))
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(5)
    const refused = attempts.filter((attempt) => attempt.status === 'rejected')
    expect(refused.map((attempt) => (attempt.reason as { code?: string }).code)).toEqual(['BI409', 'BI409', 'BI409'])
    // Closing one makes room for another.
    const open = attempts.find((attempt) => attempt.status === 'fulfilled') as PromiseFulfilledResult<Draft>
    await abandon(ada, open.value.id)
    await start(ada)
  })

  it('counts toward a daily limit, and says when to try again', async () => {
    const ada = await person()
    await withSetting('uploads_per_day', '2', async () => {
      await start(ada)
      await start(ada)
      const refused = await start(ada).catch((error: { code?: string; detail?: string }) => error)
      expect(refused).toMatchObject({ code: 'BI429' })
      expect((refused as { detail: string }).detail).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    })
  })
})

describe('the duplicate check', () => {
  it('passes a new picture, and saves its hashes on the draft', async () => {
    const ada = await person()
    const draft = await start(ada)
    const phash = randomBits(64)
    const pdq = randomBits(256)
    expect(await check(ada, draft.id, phash, pdq)).toEqual({ verdict: 'none', duplicate_of: null })
    const { rows } = await owner.query('select phash, pdq, checked_at is not null as checked from public.uploads where image_id = $1', [draft.id])
    expect(rows).toEqual([{ phash, pdq, checked: true }])
    expect((await myUpload(ada, draft.id))[0]).toMatchObject({ checked: true, files_made: false })
  })

  it('refuses a picture already in the library, whoever added it, and shows which', async () => {
    const earlier = await person()
    const ada = await person()
    const phash = randomBits(64)
    const there = await picture(earlier, { phash })
    const draft = await start(ada)
    // One bit apart: the same picture, saved again.
    const near = (phash[0] === '0' ? '1' : '0') + phash.slice(1)
    expect(await check(ada, draft.id, near)).toEqual({ verdict: 'duplicate', duplicate_of: there })
    expect(await pictureExists(draft.id)).toBe(false)
    expect(await myUpload(ada, draft.id)).toEqual([])
    expect((await record(draft.id))!.outcome).toBe('duplicate')
    expect(await fileJobs(draft.id)).toEqual([{ kind: 'delete_files', priority: 1, keys: [draft.key], waits: true }])
  })

  it('doesn\'t count a hidden picture, or someone\'s unfinished upload, as already there', async () => {
    const earlier = await person()
    const ada = await person()
    const hiddenHash = randomBits(64)
    await picture(earlier, { phash: hiddenHash, status: 'hidden' })
    const first = await start(ada)
    expect((await check(ada, first.id, hiddenHash)).verdict).toBe('none')
    const other = await start(earlier)
    expect((await check(earlier, other.id, hiddenHash)).verdict).toBe('none')
  })

  it('refuses a blocked file with a plain answer, and deletes it', async () => {
    const ada = await person()
    const blocked = await blockedHash('copyright')
    const draft = await start(ada)
    expect(await check(ada, draft.id, randomBits(64), blocked.pdq)).toEqual({ verdict: 'blocked', duplicate_of: null })
    expect(await pictureExists(draft.id)).toBe(false)
    expect(await record(draft.id)).toMatchObject({ outcome: 'blocked', blocked_hash_id: blocked.id, evidence_key: null })
    expect(await fileJobs(draft.id)).toEqual([{ kind: 'delete_files', priority: 1, keys: [draft.key], waits: true }])
  })

  it.each([['child_safety'], ['intimate_image']])('keeps a file that matches a blocked %s hash as evidence, first in line', async (reason) => {
    const ada = await person()
    const pdq = randomBits(256)
    await blockedHash('copyright', pdq)
    const blocked = await blockedHash(reason, pdq)
    const draft = await start(ada)
    // The answer is the same as for any blocked file.
    expect(await check(ada, draft.id, randomBits(64), pdq)).toEqual({ verdict: 'blocked', duplicate_of: null })
    expect(await record(draft.id)).toMatchObject({ outcome: 'blocked', blocked_hash_id: blocked.id, evidence_key: draft.key })
    expect(await fileJobs(draft.id)).toEqual([{ kind: 'quarantine_files', priority: 0, keys: [draft.key], waits: false }])
  })

  it('lets a file through once its blocked hash is lifted', async () => {
    const ada = await person()
    const blocked = await blockedHash('copyright')
    await owner.query(`update public.blocked_hashes set lifted_at = now(), lifted_by = $2, lift_reason = 'A counter-notice.' where id = $1`, [
      blocked.id,
      ada.userId,
    ])
    const draft = await start(ada)
    expect((await check(ada, draft.id, randomBits(64), blocked.pdq)).verdict).toBe('none')
  })

  it('runs once for each upload, only for its uploader, and needs both hashes', async () => {
    const ada = await person()
    const other = await person()
    const draft = await start(ada)
    expect(await errorCodeOf(check(other, draft.id))).toBe('BI404')
    expect(await errorCodeOf(check(ada, '999999999'))).toBe('BI404')
    expect(
      await errorCodeOf(db.asUser(ada, (tx) => tx.query(sql`select verdict from private.record_upload_check(${draft.id}, null, null)`))),
    ).toBe('22023')
    await check(ada, draft.id)
    expect(await errorCodeOf(check(ada, draft.id))).toBe('BI409')
  })

  it('counts toward the hourly limit, and a refused check leaves the upload unchecked', async () => {
    const ada = await person()
    const first = await start(ada)
    const second = await start(ada)
    await withSetting('duplicate_checks_per_hour', '1', async () => {
      await check(ada, first.id)
      expect(await errorCodeOf(check(ada, second.id))).toBe('BI429')
    })
    expect((await myUpload(ada, second.id))[0]).toMatchObject({ checked: false })
  })
})

describe('going live', () => {
  const live = async (id: string) =>
    (
      await owner.query(
        `select i.status, i.title, i.creator, i.year, i.location, i.unknown, i.source_url, i.ratio::float as ratio, i.tone, i.hue,
                i.label_count, f.key, f.content_type, f.width, f.height, f.bytes::int as bytes, f.web_version,
                f.phash is not null and f.pdq is not null as hashed
         from public.images i left join public.image_files f on f.id = i.file_id where i.id = $1`,
        [id],
      )
    ).rows[0]

  it('happens when the details arrive after the files', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    expect(await saveFiles(ada, draft.id)).toEqual({ state: 'waiting', duplicate_of: null })
    expect((await live(draft.id)).status).toBe('processing')
    expect(await saveDetails(ada, draft.id, [{ text: labelText('one'), raw: 'One' }], { link: 'https://example.org/one' })).toEqual({ state: 'live', duplicate_of: null })
    expect(await live(draft.id)).toEqual({
      status: 'live',
      title: 'Untitled',
      creator: 'Someone',
      year: '1999',
      location: 'Lagos',
      unknown: [],
      source_url: 'https://example.org/one',
      ratio: 0.75,
      tone: '#aabbcc',
      hue: 30,
      label_count: 1,
      key: draft.key,
      content_type: 'image/jpeg',
      width: 1200,
      height: 900,
      bytes: 345678,
      web_version: 1,
      hashed: true,
    })
    expect((await record(draft.id))!.outcome).toBe('live')
    expect((await owner.query('select 1 from public.uploads where image_id = $1', [draft.id])).rowCount).toBe(0)
    expect(await myUpload(ada, draft.id)).toEqual([])
  })

  it('happens when the files arrive after the details, so completing never waits', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    expect(await saveDetails(ada, draft.id, [{ text: labelText('two'), raw: 'two' }])).toEqual({ state: 'waiting', duplicate_of: null })
    expect((await live(draft.id)).status).toBe('processing')
    expect((await myUpload(ada, draft.id))[0]).toMatchObject({ details_saved: true, files_made: false })
    expect(await saveFiles(ada, draft.id)).toEqual({ state: 'live', duplicate_of: null })
    expect(await live(draft.id)).toMatchObject({ status: 'live', label_count: 1, key: draft.key })
  })

  it('shows the picture to everyone, records the change, and queues its cached answers for deletion', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    await saveFiles(ada, draft.id)
    await saveDetails(ada, draft.id)
    const seen = await db.asAnonCached((tx) =>
      tx.query(sql`select id, file_key, web_version from public.visible_images where id = ${draft.id}`),
    )
    expect(seen).toEqual([{ id: draft.id, file_key: draft.key, web_version: 1 }])
    const events = await owner.query(
      `select kind, old_value, new_value from public.visibility_events where target_type = 'image' and target_id = $1`,
      [draft.id],
    )
    expect(events.rows).toEqual([{ kind: 'status', old_value: 'processing', new_value: 'live' }])
    const cached = await owner.query(`select 1 from public.outbox where kind = 'delete_cached' and payload -> 'tags' ? $1`, [`image:${draft.id}`])
    expect(cached.rowCount).toBe(1)
    expect(await fileJobs(draft.id)).toEqual([])
  })

  it('checks for duplicates again as it goes live: of five uploads of one picture, one is kept', async () => {
    const ada = await person()
    const phash = randomBits(64)
    const drafts: Draft[] = []
    for (let i = 0; i < 5; i += 1) {
      const draft = await start(ada)
      // Each passes: an unfinished upload doesn't count as already there.
      expect((await check(ada, draft.id, phash)).verdict).toBe('none')
      await saveFiles(ada, draft.id)
      drafts.push(draft)
    }
    const went = await Promise.all(drafts.map((draft) => saveDetails(ada, draft.id)))
    const kept = drafts.filter((_, i) => went[i]!.state === 'live')
    expect(kept).toHaveLength(1)
    expect(went.filter((saved) => saved.state === 'duplicate').map((saved) => saved.duplicate_of)).toEqual(
      Array.from({ length: 4 }, () => kept[0]!.id),
    )
    for (const draft of drafts) expect(await pictureExists(draft.id)).toBe(draft === kept[0])
  })

  it('refuses a file blocked after its check, and keeps it as evidence, whichever step comes second', async () => {
    const ada = await person()
    for (const second of ['details', 'files'] as const) {
      const pdq = randomBits(256)
      const draft = await start(ada)
      expect((await check(ada, draft.id, randomBits(64), pdq)).verdict).toBe('none')
      const blocked = await blockedHash('child_safety', pdq)
      const saved =
        second === 'details'
          ? (await saveFiles(ada, draft.id), await saveDetails(ada, draft.id))
          : (await saveDetails(ada, draft.id), await saveFiles(ada, draft.id))
      expect(saved).toEqual({ state: 'blocked', duplicate_of: null })
      expect(await pictureExists(draft.id)).toBe(false)
      expect(await record(draft.id)).toMatchObject({ outcome: 'blocked', blocked_hash_id: blocked.id, evidence_key: draft.key })
      expect(await fileJobs(draft.id)).toEqual([{ kind: 'quarantine_files', priority: 0, keys: [draft.key], waits: false }])
    }
  })

  it('takes a link only as an http or https address', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    for (const link of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<p>x', 'file:///etc/passwd', 'vbscript:x']) {
      expect(await errorCodeOf(saveDetails(ada, draft.id, [], { link }))).toBe('22023')
    }
    const plain = await checkedDraft(ada)
    for (const link of ['example.org/page, seen in 2019', 'example.org', 'https://asdf', 'https://a b.com']) {
      expect(await errorCodeOf(saveDetails(ada, plain.id, [], { link }))).toBe('23514')
    }
    await saveDetails(ada, draft.id, [], { link: 'HTTPS://example.org/a?b=c' })
  })

  it('refuses files larger than the limit on pixels', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    expect(await errorCodeOf(saveFiles(ada, draft.id, 8000, 6000))).toBe('22023')
    await saveFiles(ada, draft.id, 8000, 5000)
  })

  it('takes a caption with each of its four parts given or marked unknown, never both or neither', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    for (const caption of [
      { title: null },
      { title: 'A title', unknown: ['title'] },
      { year: null, unknown: ['location'] },
      { unknown: ['mood'] },
      { creator: null, unknown: ['creator', 'creator'] },
    ]) {
      expect(await errorCodeOf(saveDetails(ada, draft.id, [], caption))).toBe('22023')
    }
    // Longer than the caption allows, or with a line break in it.
    expect(await errorCodeOf(saveDetails(ada, draft.id, [], { title: 'x'.repeat(301) }))).toBe('23514')
    expect(await errorCodeOf(saveDetails(ada, draft.id, [], { location: 'a\nb' }))).toBe('23514')
    await saveDetails(ada, draft.id, [], { title: null, creator: null, year: null, location: null, unknown: ['title', 'creator', 'year', 'location'] })
    await saveFiles(ada, draft.id)
    expect(await live(draft.id)).toMatchObject({ status: 'live', title: null, unknown: ['title', 'creator', 'year', 'location'] })
  })

  it('takes a year only in the forms BI writes', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    for (const year of ['asdfgh', '19', '9999', 'circa 1920']) {
      expect(await errorCodeOf(saveDetails(ada, draft.id, [], { year })), year).toBe('23514')
    }
    await saveDetails(ada, draft.id, [], { year: 'c. 1920' })
    await saveFiles(ada, draft.id)
    expect(await live(draft.id)).toMatchObject({ status: 'live', year: 'c. 1920' })
  })

  it('takes each step once, in order, and only from the uploader', async () => {
    const ada = await person()
    const other = await person()
    const draft = await start(ada)
    // Nothing before the duplicate check has passed.
    expect(await errorCodeOf(saveFiles(ada, draft.id))).toBe('BI409')
    expect(await errorCodeOf(saveDetails(ada, draft.id))).toBe('BI409')
    await check(ada, draft.id)
    expect(await errorCodeOf(saveFiles(other, draft.id))).toBe('BI404')
    expect(await errorCodeOf(saveDetails(other, draft.id))).toBe('BI404')
    await saveFiles(ada, draft.id)
    expect(await errorCodeOf(saveFiles(ada, draft.id))).toBe('BI409')
    await saveDetails(ada, draft.id)
    // Live now: there's no upload left to change.
    expect(await errorCodeOf(saveDetails(ada, draft.id))).toBe('BI404')
    expect(await errorCodeOf(check(ada, draft.id))).toBe('BI404')
  })

  it('is refused to someone suspended part-way through', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    await owner.query(`update public.users set status = 'suspended' where id = $1`, [ada.userId])
    expect(await errorCodeOf(saveFiles(ada, draft.id))).toBe(permissionDenied)
    expect(await errorCodeOf(saveDetails(ada, draft.id))).toBe(permissionDenied)
    expect(await errorCodeOf(abandon(ada, draft.id))).toBe(permissionDenied)
    expect(await myUpload(ada, draft.id)).toEqual([])
  })
})

describe('the labels given with an upload', () => {
  const finish = async (who: TestPerson, labels: Label[]) => {
    const draft = await checkedDraft(who)
    await saveFiles(who, draft.id)
    expect(await saveDetails(who, draft.id, labels)).toEqual({ state: 'live', duplicate_of: null })
    return draft
  }
  const links = async (id: string) =>
    (
      await owner.query<{ text: string; raw_text: string; context: string; added_by: string }>(
        `select l.text, il.raw_text, il.context, il.added_by from public.image_labels il
         join public.labels l on l.id = il.label_id where il.image_id = $1 order by l.text`,
        [id],
      )
    ).rows
  const labelRow = async (text: string) =>
    (await owner.query('select id, image_count, contributor_count from public.labels where text = $1', [text])).rows[0]

  it('makes new labels and reuses ones already there, each linked as given while uploading', async () => {
    const ada = await person()
    const ben = await person()
    const first = await finish(ada, [{ text: labelText('shared'), raw: 'Shared' }, { text: labelText('ada only'), raw: ' ada  only ' }])
    expect(await links(first.id)).toEqual([
      { text: labelText('ada only'), raw_text: ' ada  only ', context: 'upload', added_by: ada.userId },
      { text: labelText('shared'), raw_text: 'Shared', context: 'upload', added_by: ada.userId },
    ])
    const before = await labelRow(labelText('shared'))
    await finish(ben, [{ text: labelText('shared'), raw: 'shared' }])
    expect(await labelRow(labelText('shared'))).toEqual({ id: before.id, image_count: 2, contributor_count: 2 })
  })

  it('follows another spelling or a merged label to the label it stands for, linking it once', async () => {
    const ada = await person()
    const target = (await owner.query<{ id: string }>('insert into public.labels (text) values ($1) returning id', [labelText('colour')])).rows[0]!.id
    await owner.query('insert into public.label_aliases (alias, label_id) values ($1, $2)', [labelText('color'), target])
    await owner.query(`insert into public.labels (text, status, merged_into) values ($1, 'merged', $2)`, [labelText('colours'), target])
    const draft = await finish(ada, [
      { text: labelText('color'), raw: 'Color' },
      { text: labelText('colours'), raw: 'colours' },
      { text: labelText('colour'), raw: 'colour' },
    ])
    expect((await links(draft.id)).map((link) => link.text)).toEqual([labelText('colour')])
    // The other spelling made no label of its own.
    expect(await labelRow(labelText('color'))).toBeUndefined()
  })

  it('passes over a hidden label without a word, and still goes live', async () => {
    const ada = await person()
    await owner.query(`insert into public.labels (text, status) values ($1, 'hidden')`, [labelText('hidden one')])
    const draft = await finish(ada, [{ text: labelText('hidden one'), raw: 'hidden one' }, { text: labelText('fine'), raw: 'fine' }])
    expect((await links(draft.id)).map((link) => link.text)).toEqual([labelText('fine')])
  })

  it('takes at most six, each once, each a text the labels table would take', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    const seven = Array.from({ length: 7 }, (_, i) => ({ text: labelText(`n${i}`), raw: `n${i}` }))
    const bad: unknown[] = [
      seven,
      [{ text: labelText('twice'), raw: 'a' }, { text: labelText('twice'), raw: 'b' }],
      [{ text: `${prefix}a/b`, raw: 'a/b' }],
      [{ text: ` ${prefix}lead`, raw: 'lead' }],
      [{ text: `${prefix}two  spaces`, raw: 'x' }],
      [{ text: '', raw: 'x' }],
      [{ text: `${prefix}${'x'.repeat(100)}`, raw: 'x' }],
      [{ text: labelText('raw'), raw: '' }],
      [{ text: labelText('raw'), raw: 'x'.repeat(201) }],
      [{ text: labelText('raw') }],
      [{ text: `${prefix}four words are many`, raw: 'x' }],
      [{ text: 5, raw: 'x' }],
      ['just a string'],
      { text: labelText('not a list'), raw: 'x' },
    ]
    for (const labels of bad) {
      expect(await errorCodeOf(saveDetails(ada, draft.id, labels as Label[]))).toBe('22023')
    }
    await saveDetails(ada, draft.id, seven.slice(0, 6))
  })

  it('doesn\'t count them toward the hourly label limit: the upload has its own', async () => {
    const ada = await person()
    await withSetting('labels_per_hour', '0', async () => {
      const draft = await finish(ada, [{ text: labelText('free a'), raw: 'a' }, { text: labelText('free b'), raw: 'b' }])
      expect(await links(draft.id)).toHaveLength(2)
    })
  })

  it('counts right, and opens a field, when eight uploads sharing labels go live at once', async () => {
    const uploaders: TestPerson[] = []
    const drafts: Draft[] = []
    for (let i = 0; i < 8; i += 1) uploaders.push(await person())
    for (const who of uploaders) {
      const draft = await checkedDraft(who)
      await saveFiles(who, draft.id)
      drafts.push(draft)
    }
    const shared = [labelText('crowd b'), labelText('crowd a')]
    const went = await Promise.all(
      uploaders.map((who, i) =>
        saveDetails(who, drafts[i]!.id, [
          // Given in a different order by each, to tempt a deadlock.
          ...(i % 2 === 0 ? shared : [...shared].reverse()).map((text) => ({ text, raw: text })),
          { text: labelText(`own ${i}`), raw: 'own' },
        ]),
      ),
    )
    expect(went.map((saved) => saved.state)).toEqual(Array.from({ length: 8 }, () => 'live'))
    for (const text of shared) {
      const { rows } = await owner.query('select image_count, contributor_count, opened_at is not null as opened from public.labels where text = $1', [text])
      expect(rows).toEqual([{ image_count: 8, contributor_count: 8, opened: true }])
    }
  })
})

describe('an upload that doesn\'t finish', () => {
  it('is erased when its uploader closes the panel, with a job to delete its files', async () => {
    const ada = await person()
    const other = await person()
    const draft = await checkedDraft(ada)
    // Someone else's closing does nothing, with the same answer.
    await abandon(other, draft.id)
    expect(await pictureExists(draft.id)).toBe(true)
    await abandon(ada, draft.id)
    expect(await pictureExists(draft.id)).toBe(false)
    expect((await record(draft.id))!.outcome).toBe('abandoned')
    expect(await fileJobs(draft.id)).toEqual([{ kind: 'delete_files', priority: 1, keys: [draft.key], waits: true }])
    // Again: nothing more happens.
    await abandon(ada, draft.id)
    expect(await fileJobs(draft.id)).toHaveLength(1)
  })

  it('is recorded as failed when the processor couldn\'t make its files', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    await abandon(ada, draft.id, true)
    expect((await record(draft.id))!.outcome).toBe('failed')
  })

  it('leaves no record of a change and clears no cached answers: it was never shown', async () => {
    const ada = await person()
    const draft = await checkedDraft(ada)
    await abandon(ada, draft.id)
    const events = await owner.query(`select 1 from public.visibility_events where target_type = 'image' and target_id = $1`, [draft.id])
    expect(events.rowCount).toBe(0)
    const cached = await owner.query(`select 1 from public.outbox where kind = 'delete_cached' and payload -> 'tags' ? $1`, [`image:${draft.id}`])
    expect(cached.rowCount).toBe(0)
  })

  it('stays when someone has put a hold on it, without a word, and never stops the clean-ups', async () => {
    const ada = await person()
    const held = await checkedDraft(ada)
    await owner.query('update public.images set legal_hold = true where id = $1', [held.id])
    // Closing it answers as it always does, and nothing is deleted or queued.
    await abandon(ada, held.id)
    expect(await pictureExists(held.id)).toBe(true)
    expect(await fileJobs(held.id)).toEqual([])
    expect((await record(held.id))!.outcome).toBe('started')
    await owner.query(`update public.uploads set created_at = now() - interval '3 hours' where image_id = $1`, [held.id])
    await owner.query('select uploads_expired from private.run_cleanups()')
    expect(await pictureExists(held.id)).toBe(true)
  })

  it('is swept away after two hours, by the clean-ups, and a newer one is left alone', async () => {
    const ada = await person()
    const old = await checkedDraft(ada)
    const half = await checkedDraft(ada)
    await saveDetails(ada, half.id)
    const fresh = await start(ada)
    await owner.query(`update public.uploads set created_at = now() - interval '3 hours' where image_id = any($1::bigint[])`, [[old.id, half.id]])
    const { rows } = await owner.query<{ uploads_expired: number }>('select uploads_expired from private.run_cleanups()')
    expect(rows[0]!.uploads_expired).toBeGreaterThanOrEqual(2)
    expect(await pictureExists(old.id)).toBe(false)
    expect(await pictureExists(half.id)).toBe(false)
    expect(await pictureExists(fresh.id)).toBe(true)
    expect((await record(old.id))!.outcome).toBe('expired')
    expect(await fileJobs(old.id)).toEqual([{ kind: 'delete_files', priority: 1, keys: [old.key], waits: true }])
    expect((await owner.query<{ n: number }>('select private.expire_uploads() as n')).rows[0]!.n).toBe(0)
  })
})

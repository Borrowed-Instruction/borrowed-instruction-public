// Changing a picture's details, flagging readings and edits, and three-word labels (pull request 26),
// against the local Supabase: anyone signed in may change the details of a picture they can see, and
// every change is kept; the history is read by signed-in people and written by nobody else; the
// operators hide an edit or put its old values back; flags on readings and edits keep what's flagged
// without changing it; and no label longer than three words is saved.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, sql, type Database, type Transaction } from '../../src/server/db/database.js'
import { readLink } from '../../src/shared/link.js'
import { readYear } from '../../src/shared/year.js'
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

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 4 })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await removePictures(owner, pictures)
  await owner.query('delete from public.image_labels where label_id in (select id from public.labels where text = any($1::text[]))', [
    labelTexts,
  ])
  await owner.query('delete from public.labels where text = any($1::text[])', [labelTexts])
  await removePeople(owner, people)
  // What these tests queued counts as dealt with, for the files that run after this one.
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

async function person(options?: Parameters<typeof addPerson>[1]): Promise<TestPerson> {
  const made = await addPerson(owner, options)
  people.push(made)
  return made
}

type Details = { title?: string | null; creator?: string | null; year?: string | null; location?: string | null; link?: string | null; unknown?: string[] }

/** A live picture whose details are set, its queued jobs counted as dealt with. */
async function picture(uploader: TestPerson, details: Details = {}, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  await owner.query(
    `update public.images set title = $2, creator = $3, year = $4, location = $5, source_url = $6, unknown = $7 where id = $1`,
    [id, details.title ?? null, details.creator ?? null, details.year ?? null, details.location ?? null, details.link ?? null, details.unknown ?? []],
  )
  await owner.query(
    `update public.outbox set status = 'done', done_at = now(), leased_until = null
     where status = 'pending' and (payload ->> 'image_id' = $1 or payload -> 'tags' ? ('image:' || $1))`,
    [id],
  )
  return id
}

type Change = {
  title?: string
  creator?: string
  year?: string
  location?: string
  link?: string
  unknown?: string[]
  removeLink?: boolean
}

const save = (image: string, change: Change) => async (tx: Transaction) => {
  const [row] = await tx.query<{ answer: string }>(sql`
    select private.edit_picture_details(
      ${image}::bigint, ${change.title ?? null}, ${change.creator ?? null}, ${change.year ?? null},
      ${change.location ?? null}, ${change.link ?? null}, ${change.unknown ?? []}::text[], ${change.removeLink ?? false}
    ) as answer`)
  return row!.answer
}

const edit = (who: TestPerson, image: string, change: Change = {}) => db.asUser(who, save(image, change))

async function detailsOf(image: string) {
  const { rows } = await owner.query<Details & { unknown: string[] }>(
    'select title, creator, year, location, source_url as link, unknown from public.images where id = $1',
    [image],
  )
  return rows[0]!
}

async function historyOf(image: string) {
  const { rows } = await owner.query<{
    id: string
    edited_by: string | null
    by_operator: string | null
    changes: Record<string, { from: string | null; to: string | null }>
    hidden: boolean
  }>('select id, edited_by, by_operator, changes, hidden from public.image_edits where image_id = $1 order by id', [image])
  return rows
}

async function cacheJobsOf(image: string) {
  const { rows } = await owner.query<{ tags: string[]; priority: number }>(
    `select payload -> 'tags' as tags, priority from public.outbox
     where kind = 'delete_cached' and status = 'pending' and payload -> 'tags' ? ('image:' || $1)`,
    [image],
  )
  return rows
}

async function count(query: string, values: readonly unknown[]): Promise<number> {
  const { rows } = await owner.query<{ n: string }>(query, [...values])
  return Number(rows[0]!.n)
}

const op = async (call: string, values: readonly unknown[]) => {
  const { rows } = await owner.query<{ answer: string }>(`select ${call} as answer`, [...values])
  return rows[0]!.answer
}

async function withSetting<T>(key: string, value: string, work: () => Promise<T>): Promise<T> {
  const { rows } = await owner.query<{ value: unknown }>('select value from public.settings where key = $1', [key])
  await owner.query('update public.settings set value = $2::jsonb where key = $1', [key, value])
  try {
    return await work()
  } finally {
    await owner.query('update public.settings set value = $2::jsonb where key = $1', [key, JSON.stringify(rows[0]!.value)])
  }
}

async function readingBy(author: TestPerson, image: string): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.readings (image_id, author_id, text) values ($1, $2, 'A reading.') returning id`,
    [image, author.userId],
  )
  return rows[0]!.id
}

const flagIt = (type: 'image' | 'reading' | 'image_edit', id: string) => (tx: Transaction) =>
  tx.query(sql`insert into public.reports (target_type, target_id, reason) values (${type}, ${id}::bigint, 'Look at this.')`)

const flag = (who: TestPerson, type: 'image' | 'reading' | 'image_edit', id: string) => db.asUser(who, flagIt(type, id))

const openFlag = async (type: string, id: string) => {
  const { rows } = await owner.query<{ id: string }>(
    `select id from public.reports where target_type = $1 and target_id = $2 and status = 'open'`,
    [type, id],
  )
  return rows[0]!.id
}

const deletePicture = (who: TestPerson, image: string) =>
  db.asUser(who, async (tx) => {
    const [row] = await tx.query<{ deleted: boolean }>(sql`select private.delete_my_picture(${image}::bigint) as deleted`)
    return row?.deleted
  })

const cleanUp = () => owner.query('select * from private.run_cleanups()')

describe('changing a picture\'s details', () => {
  it('lets anyone signed in change them, keeping only what changed, and clears its cached answers', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader, { title: 'Old', year: '1987', location: 'Lagos', unknown: ['creator'] })
    expect(await edit(ada, image, { year: '1988', creator: 'Ada', location: 'Lagos' })).toBe('saved')
    expect(await detailsOf(image)).toEqual({ title: 'Old', creator: 'Ada', year: '1988', location: 'Lagos', link: null, unknown: [] })
    expect(await historyOf(image)).toEqual([
      {
        id: expect.any(String), edited_by: ada.userId, by_operator: null, hidden: false,
        changes: { year: { from: '1987', to: '1988' }, creator: { from: null, to: 'Ada' } },
      },
    ])
    expect(await cacheJobsOf(image)).toEqual([{ tags: [`image:${image}`, 'home'], priority: 1 }])
  })

  it('writes and keeps nothing when nothing changes', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader, { year: '1987', unknown: ['title'] })
    expect(await edit(ada, image, { year: '1987', unknown: ['title'] })).toBe('unchanged')
    expect(await edit(ada, image)).toBe('unchanged')
    expect(await historyOf(image)).toEqual([])
    expect(await cacheJobsOf(image)).toEqual([])
  })

  it('marks a field unknown, gives one that was, and adds and takes off a link', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader, { title: 'T', link: 'https://example.com/a', unknown: ['location'] })
    await edit(ada, image, { unknown: ['title'], location: 'Accra', removeLink: true })
    expect(await detailsOf(image)).toMatchObject({ title: null, location: 'Accra', link: null, unknown: ['title'] })
    expect((await historyOf(image))[0]!.changes).toEqual({
      title: { from: 'T', to: null }, location: { from: null, to: 'Accra' }, link: { from: 'https://example.com/a', to: null },
    })
    await edit(ada, image, { link: 'HTTP://example.com/b' })
    expect((await detailsOf(image)).link).toBe('HTTP://example.com/b')
  })

  it('refuses a value and unknown at once, a link that isn\'t a web address, and what the columns won\'t take', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader, { title: 'T' })
    const refused: [Change, string][] = [
      [{ title: 'x', unknown: ['title'] }, '22023'],
      [{ unknown: ['title', 'title'] }, '22023'],
      [{ unknown: ['link'] }, '22023'],
      [{ link: 'https://example.com', removeLink: true }, '22023'],
      [{ link: 'javascript:alert(1)' }, '22023'],
      [{ link: 'data:text/html,x' }, '22023'],
      [{ link: 'example.com' }, '22023'],
      [{ link: ' https://example.com' }, '22023'],
      [{ title: 'x'.repeat(301) }, '23514'],
      [{ year: '1'.repeat(61) }, '23514'],
      [{ creator: 'a\u0007b' }, '23514'],
      [{ location: '' }, '23514'],
      [{ link: `https://example.com/${'a'.repeat(2000)}` }, '23514'],
    ]
    for (const [change, code] of refused) {
      expect(await errorCodeOf(edit(ada, image, change)), JSON.stringify(change).slice(0, 80)).toBe(code)
    }
    expect(await historyOf(image)).toEqual([])
    expect((await detailsOf(image)).title).toBe('T')
  })

  it('answers gone for a picture nobody may see, or one that\'s held, as for one that isn\'t there', async () => {
    const [uploader, ada] = [await person(), await person()]
    const gone = [
      await picture(uploader, {}, { status: 'hidden' }),
      await picture(uploader, {}, { status: 'restricted' }),
      await picture(uploader, {}, { status: 'processing' }),
      await picture(uploader, {}, { legalHold: true }),
      '999999999',
    ]
    for (const image of gone) {
      expect(await edit(ada, image, { title: 'New' })).toBe('gone')
    }
    for (const image of gone.slice(0, -1)) {
      expect(await historyOf(image)).toEqual([])
      expect((await detailsOf(image)).title).toBeNull()
    }
  })

  it('is refused to a visitor, a session that has ended and someone banned', async () => {
    const uploader = await person()
    const image = await picture(uploader)
    expect(await errorCodeOf(db.asAnonAction(save(image, { title: 'x' })))).toBe(permissionDenied)
    for (const options of [{ sessionRanOut: true }, { banned: true }]) {
      expect(await errorCodeOf(edit(await person(options), image, { title: 'x' }))).toBe(permissionDenied)
    }
    expect((await detailsOf(image)).title).toBeNull()
  })

  it('counts each save toward the daily limit, one that finds nothing included', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader)
    await withSetting('edits_per_day', '2', async () => {
      expect(await edit(ada, '999999999', { title: 'x' })).toBe('gone')
      expect(await edit(ada, image, { title: 'One' })).toBe('saved')
      expect(await errorCodeOf(edit(ada, image, { title: 'Two' }))).toBe('BI429')
    })
    expect((await detailsOf(image)).title).toBe('One')
  })

  it('takes two saves at once one after the other, so each history entry says what it replaced', async () => {
    const [uploader, ada, bea] = [await person(), await person(), await person()]
    const image = await picture(uploader, { year: '1987' })
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = db.asUser(ada, async (tx) => {
      await save(image, { year: '1988' })(tx)
      await held
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    const second = edit(bea, image, { year: '1989' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    release()
    await first
    expect(await second).toBe('saved')
    expect((await historyOf(image)).map((row) => row.changes)).toEqual([
      { year: { from: '1987', to: '1988' } },
      { year: { from: '1988', to: '1989' } },
    ])
  })
})

describe('the link', () => {
  const web = async (link: string) =>
    (await owner.query<{ ok: boolean }>('select private.link_is_a_web_address($1) as ok', [link])).rows[0]!.ok

  it('is taken by the database in every form the API writes', async () => {
    for (const typed of ['example.com', 'www.example.com/room', 'HTTP://Example.com', 'example.com:8080/x', 'https://münchen.de/a?b=c#d']) {
      const read = readLink(typed)
      expect(read, typed).toHaveProperty('link')
      expect(await web((read as { link: string }).link), typed).toBe(true)
    }
  })

  it('is refused by the database otherwise, and nothing is kept of the try', async () => {
    for (const link of ['', 'asdf', 'https://asdf', 'https://', 'https://.com', 'https://a b.com', 'https://example.com/a b', 'https://ada@example.com', 'javascript:x.y']) {
      expect(await web(link), link).toBe(false)
    }
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader, { title: 'T' })
    expect(await errorCodeOf(edit(ada, image, { link: 'https://asdf', title: 'New' }))).toBe('23514')
    expect(await detailsOf(image)).toMatchObject({ title: 'T', link: null })
    expect(await historyOf(image)).toEqual([])
  })
})

describe('the year', () => {
  const written = async (year: string) =>
    (await owner.query<{ ok: boolean }>('select private.year_is_written_properly($1) as ok', [year])).rows[0]!.ok

  it('is taken by the database in every form the API writes', async () => {
    for (const typed of [
      '1987', '734', 'circa 1920', 'AD 79', 'c. AD 200', '1920 CE', '450 BC', '450 BCE', '40000 BC', 'c. 15,000 BC',
      '1920s', 'mid 1980s', 'late 1950s', '850s', '19th century', 'mid 19th century', '5th century BC', '30th century BC',
      'before 1950', 'after 1920', 'before 3000 BC', '1970-75', 'c. 470 - c. 540', 'c. 1920-1930', '500-400 BC',
      '90-80 BC', 'c. 500 - 400 BC', 'c. 90 - 80 BC', '500 - c. 400 BC', '150 BC - 50 BC', '470 BC - AD 14',
      'AD 14-37', 'c. AD 14 - 37', 'AD 14 - c. 37', '14-37 CE', '14 AD - 37 AD',
    ]) {
      const read = readYear(typed)
      expect(read, typed).toHaveProperty('year')
      const { year } = read as { year: string }
      expect(await written(year), year).toBe(true)
    }
  })

  it('is refused by the database otherwise, one still to come included', async () => {
    for (const year of [
      '', 'asdfgh', '19', '0987', 'circa 1920', '1970-1975', '1925s', 'before 19', '1987 ', 'x 1987', '9999',
      'c. 9999', '9990s', '90th century', '1987–9999', '2020–3000', '9999 CE', 'AD 2030 – 500 BC', 'AD 14–9999',
    ]) {
      expect(await written(year), JSON.stringify(year)).toBe(false)
    }
  })

  it('can\'t be changed to anything else, and nothing is kept of the try', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader, { title: 'T', year: '1987' })
    for (const year of ['asdfgh', '9999']) expect(await errorCodeOf(edit(ada, image, { title: 'New', year })), year).toBe('23514')
    expect(await detailsOf(image)).toMatchObject({ title: 'T', year: '1987' })
    expect(await historyOf(image)).toEqual([])
    expect(await edit(ada, image, { year: 'c. 1920' })).toBe('saved')
  })

  it('saved before the rule stays, and an operator can put it back', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader, { title: 'T', year: 'some time ago' })
    // Changing something else leaves it alone.
    expect(await edit(ada, image, { title: 'New' })).toBe('saved')
    expect(await edit(ada, image, { year: '1987' })).toBe('saved')
    const [, change] = await historyOf(image)
    await op('ops.revert_picture_edit($1, $2, $3)', [change!.id, 'Wrong.', 'sahor'])
    expect((await detailsOf(image)).year).toBe('some time ago')
  })
})

describe('the history', () => {
  const read = (image: string) => (tx: Transaction) =>
    tx.query<{ changes: unknown }>(sql`select changes from public.image_edits where image_id = ${image}::bigint`)

  it('is read by signed-in people while the picture and the edit show, and written by nobody else', async () => {
    const [uploader, ada, bea] = [await person(), await person(), await person()]
    const image = await picture(uploader)
    await edit(ada, image, { title: 'Seen' })
    expect(await db.asUser(bea, read(image))).toHaveLength(1)
    expect(await errorCodeOf(db.asAnonCached(read(image)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asAnonAction(read(image)))).toBe(permissionDenied)
    for (const query of [
      sql`insert into public.image_edits (image_id, edited_by, changes) values (${image}::bigint, ${bea.userId}::uuid, '{"title":{"from":null,"to":"x"}}')`,
      sql`update public.image_edits set hidden = true`,
      sql`delete from public.image_edits`,
    ]) {
      expect(await errorCodeOf(db.asUser(bea, (tx) => tx.query(query)))).toBe(permissionDenied)
    }

    await owner.query('update public.image_edits set hidden = true where image_id = $1', [image])
    expect(await db.asUser(bea, read(image))).toEqual([])
    await owner.query('update public.image_edits set hidden = false where image_id = $1', [image])
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [image])
    expect(await db.asUser(bea, read(image))).toEqual([])
  })

  it('shows in Activity, with who made each change, until the edit is hidden', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader)
    await edit(ada, image, { title: 'Seen' })
    const feed = (tx: Transaction) =>
      tx.query<{ kind: string; done_by: string; image_edit_id: string | null }>(sql`
        select kind, done_by, image_edit_id from public.activity where image_id = ${image}::bigint order by happened_at`)
    const [made] = await historyOf(image)
    expect(await db.asUser(ada, feed)).toEqual([
      { kind: 'upload', done_by: uploader.userId, image_edit_id: null },
      { kind: 'edit', done_by: ada.userId, image_edit_id: made!.id },
    ])
    await owner.query('update public.image_edits set hidden = true where id = $1', [made!.id])
    expect((await db.asUser(ada, feed)).map((row) => row.kind)).toEqual(['upload'])
  })

  it('goes when the picture is erased', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader)
    await edit(ada, image, { title: 'Gone soon' })
    expect(await deletePicture(uploader, image)).toBe(true)
    expect(await count('select count(*) as n from public.image_edits where image_id = $1', [image])).toBe(0)
  })

  it('stays with a picture an open flag on one of its edits keeps, and goes once the flag is closed', async () => {
    const [uploader, ada, bea] = [await person(), await person(), await person()]
    const image = await picture(uploader)
    await edit(ada, image, { title: 'Flagged words' })
    const [made] = await historyOf(image)
    await flag(bea, 'image_edit', made!.id)
    expect(await deletePicture(uploader, image)).toBe(true)
    await cleanUp()
    expect(await historyOf(image)).toHaveLength(1)
    await op('ops.close_flag($1, $2, $3, $4)', [await openFlag('image_edit', made!.id), 'dismissed', 'Fine.', 'sahor'])
    await cleanUp()
    expect(await count('select count(*) as n from public.images where id = $1', [image])).toBe(0)
  })
})

describe('the operators\' commands for edits', () => {
  it('hide an edit and show it again, logged and recorded', async () => {
    const [uploader, ada] = [await person(), await person()]
    const image = await picture(uploader)
    await edit(ada, image, { title: 'Words' })
    const [made] = await historyOf(image)
    await op('ops.hide_picture_edit($1, $2, $3)', [made!.id, 'Unkind.', 'sahor'])
    expect((await historyOf(image))[0]!.hidden).toBe(true)
    expect(await errorCodeOf(op('ops.hide_picture_edit($1, $2, $3)', [made!.id, 'Again.', 'sahor']))).toBe('22023')
    await op('ops.restore_picture_edit($1, $2, $3)', [made!.id, 'A mistake.', 'justin'])
    expect((await historyOf(image))[0]!.hidden).toBe(false)
    expect((await detailsOf(image)).title).toBe('Words')
    expect(await errorCodeOf(op('ops.hide_picture_edit($1, $2, $3)', [made!.id, 'Unkind.', 'nobody']))).toBe('22023')
    const logged = await owner.query(
      `select action, operator from public.moderation_log where target_type = 'image_edit' and target_id = $1 order by id`,
      [made!.id],
    )
    expect(logged.rows).toEqual([
      { action: 'hide_picture_edit', operator: 'sahor' },
      { action: 'restore_picture_edit', operator: 'justin' },
    ])
    const recorded = await owner.query(
      `select old_value, new_value from public.visibility_events where target_type = 'image_edit' and target_id = $1 order by seq`,
      [made!.id],
    )
    expect(recorded.rows).toEqual([
      { old_value: 'shown', new_value: 'hidden' },
      { old_value: 'hidden', new_value: 'shown' },
    ])
  })

  it('put back what an edit replaced, only where it still says what the edit wrote', async () => {
    const [uploader, ada, bea] = [await person(), await person(), await person()]
    const image = await picture(uploader, { title: 'Good', year: '1987', link: 'https://example.com/good', unknown: ['creator'] })
    await edit(ada, image, { title: 'Bad', year: '1990', creator: 'Bad too', removeLink: true })
    await edit(bea, image, { year: '1991' })
    const [first] = await historyOf(image)
    await owner.query(`update public.outbox set status = 'done', done_at = now() where status = 'pending'`)

    const answer = await op('ops.revert_picture_edit($1, $2, $3)', [first!.id, 'Abusive.', 'sahor'])
    expect(answer).toBe('Put back: creator, link, title. Left as they are, changed again since: year. The edit is hidden from Activity.')
    expect(await detailsOf(image)).toEqual({
      title: 'Good', creator: null, year: '1991', location: null, link: 'https://example.com/good', unknown: ['creator'],
    })
    const history = await historyOf(image)
    expect(history.map((row) => row.hidden)).toEqual([true, false, true])
    expect(history[2]).toMatchObject({
      edited_by: null,
      by_operator: 'sahor',
      changes: {
        title: { from: 'Bad', to: 'Good' },
        creator: { from: 'Bad too', to: null },
        link: { from: null, to: 'https://example.com/good' },
      },
    })
    expect(await cacheJobsOf(image)).toEqual([{ tags: [`image:${image}`, 'home'], priority: 0 }])

    // The operator's own entry holds the text just taken away, so it can't be brought back into Activity.
    expect(await errorCodeOf(op('ops.restore_picture_edit($1, $2, $3)', [history[2]!.id, 'A mistake.', 'sahor']))).toBe('22023')
    expect((await historyOf(image))[2]!.hidden).toBe(true)

    // Nothing left of it to put back.
    expect(await errorCodeOf(op('ops.revert_picture_edit($1, $2, $3)', [first!.id, 'Again.', 'sahor']))).toBe('22023')
    expect(await historyOf(image)).toHaveLength(3)
  })

  it('aren\'t for any app role', async () => {
    const ada = await person()
    for (const call of [
      sql`select ops.hide_picture_edit(1, 'x', 'sahor')`,
      sql`select ops.restore_picture_edit(1, 'x', 'sahor')`,
      sql`select ops.revert_picture_edit(1, 'x', 'sahor')`,
    ]) {
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(call)))).toBe(permissionDenied)
    }
  })
})

describe('flagging a reading', () => {
  it('is for anyone but its author, while it shows, and changes neither its likes nor the pin', async () => {
    const [uploader, author, ada, bea] = [await person(), await person(), await person(), await person()]
    const image = await picture(uploader)
    const reading = await readingBy(author, image)
    // Two likes pin it.
    for (const liker of [await person(), await person()]) {
      await owner.query('insert into public.reading_likes (reading_id, user_id) values ($1, $2)', [reading, liker.userId])
    }
    const state = async () =>
      (
        await owner.query(
          'select r.like_count, r.status, i.pinned_reading_id from public.readings r join public.images i on i.id = r.image_id where r.id = $1',
          [reading],
        )
      ).rows[0]
    const before = await state()
    expect(before).toMatchObject({ like_count: 2, status: 'live', pinned_reading_id: reading })

    await flag(ada, 'reading', reading)
    expect(await state()).toEqual(before)
    expect(await errorCodeOf(flag(ada, 'reading', reading))).toBe('23505')
    expect(await errorCodeOf(flag(author, 'reading', reading))).toBe(permissionDenied)
    const mine = (tx: Transaction) =>
      tx.query(sql`select id from public.reports where target_type = 'reading' and target_id = ${reading}::bigint`)
    expect(await db.asUser(ada, mine)).toHaveLength(1)
    expect(await db.asUser(bea, mine)).toEqual([])

    await owner.query(`update public.readings set status = 'hidden' where id = $1`, [reading])
    expect(await errorCodeOf(flag(bea, 'reading', reading))).toBe(permissionDenied)
    const onHidden = await readingBy(author, await picture(uploader, {}, { status: 'hidden' }))
    expect(await errorCodeOf(flag(bea, 'reading', onHidden))).toBe(permissionDenied)
    expect(await errorCodeOf(flag(bea, 'reading', '999999999'))).toBe(permissionDenied)
  })

  it('keeps a deleted reading\'s words until the flag is closed, gone from view at once', async () => {
    const [uploader, author, ada] = [await person(), await person(), await person()]
    const image = await picture(uploader)
    const reading = await readingBy(author, image)
    await flag(ada, 'reading', reading)
    await db.asUser(author, (tx) => tx.query(sql`select private.delete_my_reading(${reading}::bigint)`))
    const seen = await db.asUser(ada, (tx) => tx.query(sql`select id from public.readings where id = ${reading}::bigint`))
    expect(seen).toEqual([])
    await owner.query(`update public.readings set deleted_at = now() - interval '1 hour' where id = $1`, [reading])
    await cleanUp()
    expect(await count('select count(*) as n from public.readings where id = $1', [reading])).toBe(1)

    await op('ops.close_flag($1, $2, $3, $4)', [await openFlag('reading', reading), 'actioned', 'Dealt with.', 'sahor'])
    await cleanUp()
    expect(await count('select count(*) as n from public.readings where id = $1', [reading])).toBe(0)
  })

  it('keeps the picture its uploader deletes, until the flag is closed', async () => {
    const [uploader, author, ada] = [await person(), await person(), await person()]
    const image = await picture(uploader)
    const reading = await readingBy(author, image)
    await flag(ada, 'reading', reading)
    expect(await deletePicture(uploader, image)).toBe(true)
    await cleanUp()
    expect(await count(`select count(*) as n from public.images where id = $1 and status = 'hidden'`, [image])).toBe(1)
    await op('ops.close_flag($1, $2, $3, $4)', [await openFlag('reading', reading), 'dismissed', 'Fine.', 'sahor'])
    await cleanUp()
    expect(await count('select count(*) as n from public.images where id = $1', [image])).toBe(0)
  })
})

describe('flagging an edit', () => {
  it('is for anyone but whoever made it, while it shows', async () => {
    const [uploader, ada, bea] = [await person(), await person(), await person()]
    const image = await picture(uploader)
    await edit(ada, image, { title: 'Words' })
    const [made] = await historyOf(image)
    expect(await errorCodeOf(flag(ada, 'image_edit', made!.id))).toBe(permissionDenied)
    await flag(bea, 'image_edit', made!.id)
    expect(await errorCodeOf(flag(bea, 'image_edit', made!.id))).toBe('23505')
    await owner.query('update public.image_edits set hidden = true where id = $1', [made!.id])
    expect(await errorCodeOf(flag(uploader, 'image_edit', made!.id))).toBe(permissionDenied)
  })
})

describe('a flag and a delete at the same moment', () => {
  it('never loses a flag on a reading or an edit', async () => {
    const [uploader, author, flagger] = [await person(), await person(), await person()]
    for (const target of ['reading', 'image_edit'] as const) {
      for (const deleteFirst of [true, false]) {
        const image = await picture(uploader)
        let flagged: string
        if (target === 'reading') {
          flagged = await readingBy(author, image)
        } else {
          await edit(author, image, { title: 'Words' })
          flagged = (await historyOf(image))[0]!.id
        }
        let release!: () => void
        const held = new Promise<void>((resolve) => {
          release = resolve
        })
        const flagging = (wait: boolean) =>
          db.asUser(flagger, async (tx) => {
            await flagIt(target, flagged)(tx)
            if (wait) await held
          })
        const deleting = (wait: boolean) =>
          db.asUser(uploader, async (tx) => {
            await tx.query(sql`select private.delete_my_picture(${image}::bigint)`)
            if (wait) await held
          })
        const flags = () =>
          count('select count(*) as n from public.reports where target_type = $1 and target_id = $2', [target, flagged])

        if (deleteFirst) {
          const gone = deleting(true)
          await new Promise((resolve) => setTimeout(resolve, 200))
          const refused = errorCodeOf(flagging(false))
          await new Promise((resolve) => setTimeout(resolve, 200))
          expect(await flags()).toBe(0)
          release()
          await gone
          expect(await refused).toBe(permissionDenied)
          expect(await count('select count(*) as n from public.images where id = $1', [image])).toBe(0)
        } else {
          const kept = flagging(true)
          await new Promise((resolve) => setTimeout(resolve, 200))
          const gone = deleting(false)
          await new Promise((resolve) => setTimeout(resolve, 200))
          release()
          await kept
          await gone
          expect(await count(`select count(*) as n from public.images where id = $1 and status = 'hidden'`, [image])).toBe(1)
          expect(await flags()).toBe(1)
        }
      }
    }
  })
})

describe('labels', () => {
  const word = () => `t${randomBytes(4).toString('hex')}`
  const add = (text: string) => (tx: Transaction) => {
    labelTexts.push(text)
    return tx.query(sql`insert into public.labels (text) values (${text})`)
  }

  it('are three words at most, and twelve characters in writing without spaces', async () => {
    const ada = await person()
    for (const text of [word(), `${word()} dress`, `a ${word()} dress`, `well-known ${word()} door`, '一二三四五六七八九十甲乙']) {
      await db.asUser(ada, add(text))
    }
    for (const text of [`a very ${word()} dress`, `${word()} one two three`, '一二三四五六七八九十甲乙丙']) {
      expect(await errorCodeOf(db.asUser(ada, add(text))), text).toBe('23514')
    }
  })

  it('saved longer before stay, and their counts still change', async () => {
    const uploader = await person()
    const image = await picture(uploader)
    const text = `a much older ${word()}`
    labelTexts.push(text)
    const id = await addOldLongLabel(owner, text)
    await owner.query(
      `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
       values ($1, $2, $3, 'as typed', 2, 'image')`,
      [image, id, uploader.userId],
    )
    expect(await count('select image_count as n from public.labels where id = $1', [id])).toBe(1)
    await owner.query(`update public.images set status = 'hidden' where id = $1`, [image])
    expect(await count('select image_count as n from public.labels where id = $1', [id])).toBe(0)
  })
})

// Takedowns, against the local Supabase: the operators' functions, the jobs and records every change
// gets whoever makes it, the record and the log kept as written, and the outbox runner's narrow role.
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, sql, type Database } from '../../src/server/db/database.js'
import {
  addPerson,
  addPicture,
  closeBiAppLogin,
  closeLogin,
  connectAsOwner,
  errorCodeOf,
  openBiAppLogin,
  openLogin,
  permissionDenied,
  removePeople,
  removePictures,
  type PictureOptions,
  type TestPerson,
} from './helpers.js'

let owner: pg.Client
let db: Database
let jobsUrl: string
const people: TestPerson[] = []
const pictures: string[] = []
const labelIds: string[] = []

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner) })
  jobsUrl = await openLogin(owner, 'bi_jobs')
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await closeLogin(owner, 'bi_jobs')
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

// The last job queued when each test picture was ready, so its tests see only what came after.
const readyAt = new Map<string, string>()

async function picture(uploader: TestPerson, options: PictureOptions = {}): Promise<string> {
  const id = await addPicture(owner, uploader, options)
  pictures.push(id)
  // Its jobs from going live count as done, so later changes queue new ones rather than join them.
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
    `k${randomBytes(4).toString('hex')}`,
  ])
  labelIds.push(rows[0]!.id)
  return rows[0]!.id
}

async function link(image: string, labelId: string, by: TestPerson): Promise<string> {
  const { rows } = await owner.query<{ id: string }>(
    `insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
     values ($1, $2, $3, 'as typed', 1, 'image') returning id`,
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

// Runs one of the operators' functions, as the SQL editor does, and answers what it said.
async function op(call: string, values: readonly unknown[]): Promise<string> {
  const { rows } = await owner.query<{ answer: string }>(`select ${call} as answer`, [...values])
  return rows[0]!.answer
}

const randomBits = (length: number) => Array.from(randomBytes(length), (byte) => (byte & 1 ? '1' : '0')).join('')

// What was recorded about something, leaving out a test picture going live when it was made.
async function events(type: string, id: string) {
  const { rows } = await owner.query<{ kind: string; old_value: string | null; new_value: string | null }>(
    `select kind, old_value, new_value from public.visibility_events
     where target_type = $1 and target_id = $2 and old_value is distinct from 'processing' order by seq`,
    [type, id],
  )
  return rows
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

async function logged(type: string, id: string) {
  const { rows } = await owner.query<{ operator: string; action: string; reason: string }>(
    'select operator, action, reason from public.moderation_log where target_type = $1 and target_id = $2 order by id',
    [type, id],
  )
  return rows
}

describe('the operators\' functions', () => {
  it('can be run only by the owner, as in the SQL editor: no app role or the runner can reach them', async () => {
    const ada = await person()
    const call = sql`select ops.hide_picture(1, 'x', 'sahor')`
    expect(await errorCodeOf(db.asAnonAction((tx) => tx.query(call)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(call)))).toBe(permissionDenied)
    expect(await errorCodeOf(asRunner((client) => client.query(`select ops.hide_picture(1, 'x', 'sahor')`)))).toBe(permissionDenied)
  })

  it('refuse an unknown operator or an empty reason, and change nothing then', async () => {
    const shown = await picture(await person())
    expect(await errorCodeOf(op('ops.hide_picture($1, $2, $3)', [shown, 'Spam.', 'mallory']))).toBe('22023')
    expect(await errorCodeOf(op('ops.hide_picture($1, $2, $3)', [shown, '  ', 'sahor']))).toBe('22023')
    expect(await logged('image', shown)).toEqual([])
    const { rows } = await owner.query('select status from public.images where id = $1', [shown])
    expect(rows).toEqual([{ status: 'live' }])
  })

  it('hide a picture: logged, recorded, its files queued to leave public view, its cached answers deleted', async () => {
    const uploader = await person()
    const shown = await picture(uploader)
    const labelId = await label()
    await link(shown, labelId, uploader)
    expect(await op('ops.hide_picture($1, $2, $3)', [shown, 'Reported as spam.', 'sahor'])).toMatch(/^Hidden/)
    expect(await logged('image', shown)).toEqual([{ operator: 'sahor', action: 'hide_picture', reason: 'Reported as spam.' }])
    expect(await events('image', shown)).toEqual([{ kind: 'status', old_value: 'live', new_value: 'hidden' }])
    const queued = await jobs(shown)
    expect(queued.map((job) => job.kind)).toEqual(['hide_files', 'delete_cached'])
    expect(queued[0]!.payload.keys).toHaveLength(1)
    expect(queued[1]!.payload.tags).toEqual([`image:${shown}`, 'home', `label:${labelId}`])
    expect(await db.asAnonCached((tx) => tx.query(sql`select id from public.images where id = ${shown}`))).toEqual([])
  })

  it('restrict a picture and block its file\'s hash; restore it, lift the hash, and bring its files back', async () => {
    const shown = await picture(await person(), { pdq: randomBits(256) })
    expect(await op('ops.restrict_picture($1, $2, $3, $4)', [shown, 'copyright', 'A takedown notice.', 'justin'])).toBe(
      'Restricted, with 1 hash(es) blocked as copyright.',
    )
    const hashes = await owner.query<{ id: string; reason: string }>(
      'select id, reason from public.blocked_hashes where image_id = $1 and lifted_at is null',
      [shown],
    )
    expect(hashes.rows).toEqual([{ id: expect.any(String), reason: 'copyright' }])
    expect(await events('blocked_hash', hashes.rows[0]!.id)).toEqual([{ kind: 'hash_blocked', old_value: null, new_value: 'copyright' }])
    await op('ops.restore_picture($1, $2, $3)', [shown, 'A counter-notice.', 'justin'])
    const lifted = await owner.query('select lift_reason, lifted_by_operator from public.blocked_hashes where id = $1', [
      hashes.rows[0]!.id,
    ])
    expect(lifted.rows).toEqual([{ lift_reason: 'A counter-notice.', lifted_by_operator: 'justin' }])
    // The second cache deletion joined the first, still waiting.
    expect((await jobs(shown)).map((job) => job.kind)).toEqual(['hide_files', 'delete_cached', 'show_files'])
    expect((await events('image', shown)).map((event) => event.new_value)).toEqual(['restricted', 'live'])
  })

  it('remove a picture, but never one under a legal hold; a removed picture can\'t come back', async () => {
    const uploader = await person()
    const held = await picture(uploader, { legalHold: true })
    expect(await errorCodeOf(op('ops.remove_picture($1, $2, $3, $4)', [held, 'other', 'Illegal.', 'sahor']))).toBe('55000')
    const shown = await picture(uploader)
    await op('ops.remove_picture($1, $2, $3, $4)', [shown, 'other_illegal', 'Illegal.', 'sahor'])
    expect((await jobs(shown)).map((job) => job.kind)).toEqual(['delete_files', 'delete_cached'])
    expect(await errorCodeOf(op('ops.restore_picture($1, $2, $3)', [shown, 'Oops.', 'sahor']))).toBe('22023')
  })

  it('quarantine a picture: held, blocked as child safety, its files queued for the evidence store, and never deleted', async () => {
    const shown = await picture(await person(), { pdq: randomBits(256) })
    await op('ops.quarantine_picture($1, $2, $3)', [shown, 'A child-safety match.', 'sahor'])
    const { rows } = await owner.query('select status, legal_hold from public.images where id = $1', [shown])
    expect(rows).toEqual([{ status: 'quarantined', legal_hold: true }])
    const hashes = await owner.query('select reason from public.blocked_hashes where image_id = $1', [shown])
    expect(hashes.rows).toEqual([{ reason: 'child_safety' }])
    expect((await jobs(shown)).map((job) => job.kind)).toEqual(['quarantine_files', 'delete_cached'])
    expect(await errorCodeOf(owner.query('delete from public.images where id = $1', [shown]))).toBe('55000')
    expect((await events('image', shown)).map((event) => event.kind)).toEqual(['legal_hold', 'status'])
  })

  it('hide and restore a label, a label on a picture and a reading, deleting their cached answers', async () => {
    const uploader = await person()
    const [ada, bea, cai] = [await person(), await person(), await person()]
    const shown = await picture(uploader)
    const labelId = await label()
    const linkId = await link(shown, labelId, ada)
    const reading = await readingBy(ada, shown)
    for (const liker of [bea, cai]) {
      await owner.query('insert into public.reading_likes (reading_id, user_id) values ($1, $2)', [reading, liker.userId])
    }
    await op('ops.hide_label($1, $2, $3)', [labelId, 'Abusive.', 'sahor'])
    await op('ops.restore_label($1, $2, $3)', [labelId, 'On second look, fine.', 'sahor'])
    await op('ops.hide_label_on_picture($1, $2, $3)', [linkId, 'Not what it shows.', 'sahor'])
    await op('ops.restore_label_on_picture($1, $2, $3)', [linkId, 'It is.', 'sahor'])
    await op('ops.hide_reading($1, $2, $3)', [reading, 'Defamatory.', 'justin'])
    const pin = async () =>
      (await owner.query('select pinned_reading_id from public.images where id = $1', [shown])).rows[0]?.pinned_reading_id
    expect(await pin()).toBeNull()
    await op('ops.restore_reading($1, $2, $3)', [reading, 'Not defamatory.', 'justin'])
    expect(await pin()).toBe(reading)
    expect((await events('label', labelId)).map((event) => event.new_value)).toEqual(['hidden', 'live'])
    expect((await events('image_label', linkId)).map((event) => event.new_value)).toEqual(['hidden', 'live'])
    expect((await events('reading', reading)).map((event) => event.new_value)).toEqual(['hidden', 'live'])
    const cached = await owner.query<{ tags: string[]; priority: number }>(
      `select payload -> 'tags' as tags, priority from public.outbox where idempotency_key = $1 and status = 'pending'`,
      [`delete_cached:label:${labelId}`],
    )
    expect(cached.rows).toEqual([{ tags: ['home', `label:${labelId}`], priority: 0 }])
  })

  it('lift a legal hold, erasing what authors deleted while it held', async () => {
    const uploader = await person()
    const ada = await person()
    const held = await picture(uploader, { legalHold: true })
    const labelId = await label()
    const linkId = await link(held, labelId, ada)
    const reading = await readingBy(ada, held)
    await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_label(${held}, ${labelId})`))
    await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_reading(${reading})`))
    await owner.query(`update public.readings set deleted_at = now() - interval '1 minute' where id = $1`, [reading])
    expect(await op('ops.set_legal_hold($1, false, $2, $3)', [held, 'The case is closed.', 'sahor'])).toMatch(/1 label/)
    expect((await owner.query('select 1 from public.image_labels where id = $1', [linkId])).rows).toEqual([])
    expect((await events('image_label', linkId)).map((event) => event.kind)).toEqual(['status', 'erased'])
    await owner.query('select private.run_cleanups()')
    expect((await owner.query('select 1 from public.readings where id = $1', [reading])).rows).toEqual([])
  })

  it('close a flag, erasing the label its author deleted meanwhile, and close a removal request', async () => {
    const uploader = await person()
    const [ada, bea] = [await person(), await person()]
    const shown = await picture(uploader)
    const labelId = await label()
    const linkId = await link(shown, labelId, ada)
    const [flagged] = await db.asUser(bea, (tx) =>
      tx.query<{ id: string }>(sql`insert into public.reports (target_type, target_id, reason) values ('image_label', ${linkId}, 'Abusive.') returning id`),
    )
    const [asked] = await db.asUser(bea, (tx) =>
      tx.query<{ id: string }>(sql`insert into public.label_removal_requests (image_label_id, reason) values (${linkId}, 'Wrong.') returning id`),
    )
    await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_label(${shown}, ${labelId})`))
    expect(await op('ops.close_flag($1, $2, $3, $4)', [flagged!.id, 'dismissed', 'Not abusive.', 'justin'])).toMatch(/erased/)
    expect((await owner.query('select 1 from public.image_labels where id = $1', [linkId])).rows).toEqual([])
    expect(await op('ops.close_removal_request($1, $2, $3, $4)', [asked!.id, 'done', 'Its author deleted it.', 'justin'])).toBe('Closed.')
    expect(await errorCodeOf(op('ops.close_flag($1, $2, $3, $4)', [flagged!.id, 'dismissed', 'Again.', 'justin']))).toBe('22023')
  })

  it('quarantine a removed picture: deleting its files is cancelled, and it can never come back', async () => {
    const shown = await picture(await person())
    await op('ops.remove_picture($1, $2, $3, $4)', [shown, 'other', 'Illegal.', 'sahor'])
    await op('ops.quarantine_picture($1, $2, $3)', [shown, 'Found to be child-safety material.', 'sahor'])
    const files = await owner.query<{ kind: string; status: string }>(
      `select kind, status from public.outbox where payload ->> 'image_id' = $1 and kind <> 'delete_cached' and id > $2 order by id`,
      [shown, readyAt.get(shown)],
    )
    expect(files.rows).toEqual([
      { kind: 'delete_files', status: 'cancelled' },
      { kind: 'quarantine_files', status: 'pending' },
    ])
    expect(await errorCodeOf(op('ops.restore_picture($1, $2, $3)', [shown, 'A mistake.', 'sahor']))).toBe('22023')
  })

  it('lift a hold on a quarantined picture, keeping what authors deleted on it', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const labelId = await label()
    const linkId = await link(shown, labelId, ada)
    await op('ops.set_legal_hold($1, true, $2, $3)', [shown, 'A child-safety report.', 'sahor'])
    await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_label(${shown}, ${labelId})`))
    await op('ops.quarantine_picture($1, $2, $3)', [shown, 'Confirmed.', 'sahor'])
    expect(await op('ops.set_legal_hold($1, false, $2, $3)', [shown, 'Evidence handed over.', 'sahor'])).toMatch(/0 label/)
    const kept = await owner.query('select status from public.image_labels where id = $1', [linkId])
    expect(kept.rows).toEqual([{ status: 'removed' }])
  })

  it('lift a blocked hash on its own', async () => {
    const shown = await picture(await person(), { pdq: randomBits(256) })
    await op('ops.restrict_picture($1, $2, $3, $4)', [shown, 'privacy', 'A person asked.', 'sahor'])
    const { rows } = await owner.query<{ id: string }>('select id from public.blocked_hashes where image_id = $1', [shown])
    await op('ops.lift_blocked_hash($1, $2, $3)', [rows[0]!.id, 'They withdrew the request.', 'sahor'])
    expect(await errorCodeOf(op('ops.lift_blocked_hash($1, $2, $3)', [rows[0]!.id, 'Again.', 'sahor']))).toBe('22023')
  })
})

describe('every change is recorded and queued, whoever makes it', () => {
  it('an author deleting a reading, and Undo', async () => {
    const uploader = await person()
    const ada = await person()
    const shown = await picture(uploader)
    const reading = await readingBy(ada, shown)
    await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_reading(${reading})`))
    await db.asUser(ada, (tx) => tx.query(sql`select private.undo_delete_my_reading(${reading})`))
    expect(await events('reading', reading)).toEqual([
      { kind: 'status', old_value: 'live', new_value: 'deleted' },
      { kind: 'status', old_value: 'deleted', new_value: 'live' },
    ])
    // Both changes share one waiting cache deletion.
    expect((await jobs(shown)).filter((job) => job.kind === 'delete_cached')).toHaveLength(1)
  })

  it('deleting your own things, and Undo, count toward a limit', async () => {
    const ada = await person()
    const shown = await picture(await person())
    const reading = await readingBy(ada, shown)
    await owner.query(`update public.settings set value = '2' where key = 'deletions_per_hour'`)
    try {
      await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_reading(${reading})`))
      await db.asUser(ada, (tx) => tx.query(sql`select private.undo_delete_my_reading(${reading})`))
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_reading(${reading})`)))).toBe('BI429')
    } finally {
      await owner.query(`update public.settings set value = '60' where key = 'deletions_per_hour'`)
    }
  })

  it('a picture\'s visibility changing, and a hash deleted or blocked again, are recorded', async () => {
    const shown = await picture(await person(), { pdq: randomBits(256) })
    await owner.query(`update public.images set visibility = 'unlisted' where id = $1`, [shown])
    expect(await events('image', shown)).toEqual([{ kind: 'visibility', old_value: 'public', new_value: 'unlisted' }])
    expect((await jobs(shown)).map((job) => job.kind)).toEqual(['delete_cached'])
    await op('ops.restrict_picture($1, $2, $3, $4)', [shown, 'other', 'A test.', 'sahor'])
    const { rows } = await owner.query<{ id: string }>('select id from public.blocked_hashes where image_id = $1', [shown])
    await op('ops.lift_blocked_hash($1, $2, $3)', [rows[0]!.id, 'A test.', 'sahor'])
    await owner.query('update public.blocked_hashes set lifted_at = null, lift_reason = null, lifted_by_operator = null where id = $1', [
      rows[0]!.id,
    ])
    await owner.query('delete from public.blocked_hashes where id = $1', [rows[0]!.id])
    expect((await events('blocked_hash', rows[0]!.id)).map((event) => event.kind)).toEqual([
      'hash_blocked',
      'hash_lifted',
      'hash_blocked',
      'erased',
    ])
  })

  it('a picture erased: recorded, with each of its files queued for deletion', async () => {
    const shown = await addPicture(owner, await person())
    const files = await owner.query<{ key: string }>('select key from public.image_files where image_id = $1', [shown])
    await removePictures(owner, [shown])
    expect((await events('image', shown)).map((event) => event.kind)).toEqual(['status', 'erased'])
    const deletions = await owner.query<{ keys: string[] }>(
      `select payload -> 'keys' as keys from public.outbox where kind = 'delete_files' and payload ->> 'image_id' = $1`,
      [shown],
    )
    expect(deletions.rows).toEqual([{ keys: [files.rows[0]!.key] }])
  })
})

describe('the record and the log', () => {
  it('are kept as written, even by the owner: only the record\'s copied time can be set, once', async () => {
    const shown = await picture(await person())
    await op('ops.hide_picture($1, $2, $3)', [shown, 'A test.', 'sahor'])
    for (const query of [
      'update public.visibility_events set new_value = \'live\' where target_id = $1',
      'delete from public.visibility_events where target_id = $1',
      'update public.moderation_log set reason = \'changed\' where target_id = $1',
      'delete from public.moderation_log where target_id = $1',
    ]) {
      expect(await errorCodeOf(owner.query(query, [shown]))).toBe('55000')
    }
    await owner.query(`update public.visibility_events set copied_at = now() where target_type = 'image' and target_id = $1`, [shown])
    expect(
      await errorCodeOf(owner.query(`update public.visibility_events set copied_at = now() where target_type = 'image' and target_id = $1`, [shown])),
    ).toBe('55000')
    for (const table of ['visibility_events', 'moderation_log']) {
      await owner.query('begin')
      try {
        expect(await errorCodeOf(owner.query(`truncate public.${table}`))).toBe('55000')
      } finally {
        await owner.query('rollback')
      }
    }
  })

  it('and the queue are readable by no app role', async () => {
    const ada = await person()
    for (const query of [
      sql`select seq from public.visibility_events`,
      sql`select id from public.moderation_log`,
      sql`select id from public.outbox`,
    ]) {
      expect(await errorCodeOf(db.asAnonCached((tx) => tx.query(query)))).toBe(permissionDenied)
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
  })
})

// A transaction as the outbox runner: logged in as bi_jobs, switched to outbox_runner.
async function asRunner<T>(work: (client: pg.Client) => Promise<T>, client?: pg.Client): Promise<T> {
  const own = client ?? new pg.Client({ connectionString: jobsUrl })
  if (!client) await own.connect()
  try {
    await own.query('begin')
    await own.query('set local role outbox_runner')
    const result = await work(own)
    await own.query('commit')
    return result
  } catch (error) {
    await own.query('rollback')
    throw error
  } finally {
    if (!client) await own.end()
  }
}

describe('the outbox runner', () => {
  type Claimed = { job_id: string; kind: string; attempts: number }
  const claim = (client: pg.Client, howMany: number) =>
    client
      .query<Claimed>(`select job_id, kind, attempts from private.claim_jobs(array['delete_cached'], $1)`, [howMany])
      .then((result) => result.rows)

  // A clean queue of three test jobs.
  async function freshQueue(): Promise<string[]> {
    await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status <> 'done'`)
    const ids: string[] = []
    for (let i = 0; i < 3; i += 1) {
      const { rows } = await owner.query<{ id: string }>(
        `insert into public.outbox (kind, payload, idempotency_key) values ('delete_cached', '{"tags": ["home"]}', $1) returning id`,
        [`test:${randomBytes(6).toString('hex')}`],
      )
      ids.push(rows[0]!.id)
    }
    return ids
  }

  it('claims due jobs with a lease, and two runners never get the same one', async () => {
    const ids = await freshQueue()
    const [one, two] = [new pg.Client({ connectionString: jobsUrl }), new pg.Client({ connectionString: jobsUrl })]
    await one.connect()
    await two.connect()
    try {
      await one.query('begin')
      await one.query('set local role outbox_runner')
      await two.query('begin')
      await two.query('set local role outbox_runner')
      const first = await claim(one, 1)
      const second = await claim(two, 1)
      expect(first.map((job) => job.job_id)).toEqual([ids[0]])
      expect(second.map((job) => job.job_id)).toEqual([ids[1]])
      await one.query('commit')
      await two.query('commit')
    } finally {
      await one.end()
      await two.end()
    }
    const leased = await owner.query('select status, attempts from public.outbox where id = any($1::bigint[]) order by id', [ids])
    expect(leased.rows).toEqual([
      { status: 'running', attempts: 1 },
      { status: 'running', attempts: 1 },
      { status: 'pending', attempts: 0 },
    ])
  })

  it('finishes jobs, retries failed ones later, and fails them for good after the last attempt', async () => {
    const ids = await freshQueue()
    await asRunner(async (client) => {
      await claim(client, 3)
      await client.query('select private.finish_job($1)', [ids[0]])
      await client.query(`select private.fail_job($1, 'Vercel said no.')`, [ids[1]])
    })
    const states = await owner.query<{ status: string; waits: boolean; last_error: string | null }>(
      `select status, run_after > now() + interval '1 minute' as waits, last_error from public.outbox where id = any($1::bigint[]) order by id`,
      [ids.slice(0, 2)],
    )
    expect(states.rows).toEqual([
      { status: 'done', waits: false, last_error: null },
      { status: 'pending', waits: true, last_error: 'Vercel said no.' },
    ])
    await owner.query(`update public.outbox set status = 'pending', run_after = now(), leased_until = null, attempts = 7 where id = $1`, [ids[2]])
    await asRunner(async (client) => {
      const claimed = await client.query<Claimed>(
        `select job_id, kind, attempts from private.claim_jobs(array['delete_cached'], 5)`,
      )
      expect(claimed.rows.find((job) => job.job_id === ids[2])?.attempts).toBe(8)
      await client.query(`select private.fail_job($1, 'Still no.')`, [ids[2]])
    })
    const failed = await owner.query('select status from public.outbox where id = $1', [ids[2]])
    expect(failed.rows).toEqual([{ status: 'failed' }])
  })

  it('takes back a job whose runner\'s lease ran out', async () => {
    const ids = await freshQueue()
    await asRunner((client) => claim(client, 1))
    await owner.query(`update public.outbox set leased_until = now() - interval '1 second' where id = $1`, [ids[0]])
    const again = await asRunner((client) => claim(client, 1))
    expect(again.map((job) => [job.job_id, job.attempts])).toEqual([[ids[0], 2]])
  })

  it('runs the clean-ups: old draws, ended limit windows and readings past Undo', async () => {
    const ada = await person()
    const uploader = await person()
    const shown = await picture(uploader)
    const other = await picture(uploader)
    await owner.query(
      `insert into public.reading_mode_draws (user_id, image_a, image_b, counts_for_pairs, created_at)
       values ($1, least($2::bigint, $3::bigint), greatest($2::bigint, $3::bigint), true, now() - interval '2 hours')`,
      [ada.userId, shown, other],
    )
    await owner.query(
      `insert into public.rate_limits (user_id, action, window_start, n) values ($1, 'like', now() - interval '2 days', 3)`,
      [ada.userId],
    )
    const reading = await readingBy(ada, shown)
    await owner.query(`update public.readings set status = 'deleted', deleted_at = now() - interval '1 minute' where id = $1`, [reading])
    const [done] = await asRunner((client) =>
      client
        .query<{ readings_erased: number; draws_deleted: number; limits_pruned: number }>('select * from private.run_cleanups()')
        .then((result) => result.rows),
    )
    expect(done!.readings_erased).toBeGreaterThanOrEqual(1)
    expect(done!.draws_deleted).toBeGreaterThanOrEqual(1)
    expect(done!.limits_pruned).toBeGreaterThanOrEqual(1)
    expect((await owner.query('select 1 from public.reading_mode_draws where user_id = $1', [ada.userId])).rows).toEqual([])
  })

  const fileKinds = ['hide_files', 'show_files', 'delete_files', 'quarantine_files']
  const claimFiles = (client: pg.Client) =>
    client
      .query<{ job_id: string; kind: string }>(`select job_id, kind from private.claim_jobs($1::text[], 100)`, [fileKinds])
      .then((result) => result.rows)

  it('serves taking things out of view first', async () => {
    await freshQueue()
    await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status <> 'done'`)
    const ada = await person()
    const shown = await picture(await person())
    const reading = await readingBy(ada, shown)
    await db.asUser(ada, (tx) => tx.query(sql`select private.delete_my_reading(${reading})`))
    const other = await picture(await person())
    await op('ops.hide_picture($1, $2, $3)', [other, 'Spam.', 'sahor'])
    const [first] = await asRunner((client) =>
      client.query<{ payload: { tags: string[] } }>(`select payload from private.claim_jobs(array['delete_cached'], 1)`).then((r) => r.rows),
    )
    expect(first!.payload.tags).toContain(`image:${other}`)
  })

  it('runs only a picture\'s latest file job, and never deletes a held picture\'s files', async () => {
    await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status <> 'done'`)
    const shown = await picture(await person())
    await op('ops.hide_picture($1, $2, $3)', [shown, 'Spam.', 'sahor'])
    await op('ops.restore_picture($1, $2, $3)', [shown, 'Not spam.', 'sahor'])
    const held = await picture(await person(), { legalHold: true })
    await owner.query(
      `insert into public.outbox (kind, payload, idempotency_key) values ('delete_files', $1, $2)`,
      [JSON.stringify({ image_id: Number(held), keys: ['x'] }), `test:${randomBytes(6).toString('hex')}`],
    )
    const claimed = await asRunner(claimFiles)
    expect(claimed.map((job) => job.kind)).toEqual(['show_files'])
  })

  it('fails a job whose runner keeps stopping, and never overflows its wait', async () => {
    const ids = await freshQueue()
    await owner.query(`update public.outbox set status = 'running', attempts = 8, leased_until = now() - interval '1 second' where id = $1`, [ids[0]])
    await owner.query(`update public.outbox set status = 'running', attempts = 40, leased_until = now() + interval '1 minute' where id = $1`, [ids[1]])
    await asRunner(async (client) => {
      await claim(client, 1)
      await client.query(`select private.fail_job($1, 'Again.')`, [ids[1]])
    })
    const states = await owner.query<{ status: string }>('select status from public.outbox where id = any($1::bigint[]) order by id', [
      ids.slice(0, 2),
    ])
    expect(states.rows).toEqual([{ status: 'failed' }, { status: 'failed' }])
  })

  it('can do nothing else: no tables, no other functions', async () => {
    for (const query of [
      'select id from public.outbox',
      'select id from public.images',
      `update public.outbox set status = 'done'`,
      'select private.purge_deleted_readings()',
      'select private.is_active_curator()',
    ]) {
      expect(await errorCodeOf(asRunner((client) => client.query(query)))).toBe(permissionDenied)
    }
  })
})

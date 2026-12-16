// The file work against the local Supabase: the runner's last look before deleting files, copying
// the record of changes out, and a real run of the queue with a stand-in for Cloudflare R2.
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRunnerDatabase, sql, type RunnerDatabase } from '../../src/server/db/database.js'
import { readQueueHealth, runOutbox } from '../../src/server/jobs/outbox.js'
import { memoryImageCache, memoryStorage } from '../memory-storage.js'
import {
  addPerson,
  addPicture,
  closeLogin,
  connectAsOwner,
  errorCodeOf,
  openLogin,
  permissionDenied,
  removePeople,
  removePictures,
  type TestPerson,
} from './helpers.js'

let owner: pg.Client
let runner: RunnerDatabase
let uploader: TestPerson
const pictures: string[] = []

beforeAll(async () => {
  owner = await connectAsOwner()
  runner = createRunnerDatabase({ connectionString: await openLogin(owner, 'bi_jobs') })
  uploader = await addPerson(owner)
})

afterAll(async () => {
  await runner?.close()
  await closeLogin(owner, 'bi_jobs')
  await removePictures(owner, pictures)
  await removePeople(owner, [uploader])
  // What the tests queued and recorded counts as dealt with, for the files that run after this one.
  await settle()
  await owner.end()
})

// Everything waiting counts as done, and every change as copied, so each test sees only its own.
async function settle(): Promise<void> {
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.query(`update public.outbox set status = 'cancelled' where status = 'failed'`)
  await owner.query('update public.visibility_events set copied_at = now() where copied_at is null')
}

// A live test picture with one file, its key, and files in the stand-in as an upload would leave them.
async function picture(storage = memoryStorage()) {
  const id = await addPicture(owner, uploader)
  pictures.push(id)
  const { rows } = await owner.query<{ key: string }>('select key from public.image_files where image_id = $1', [id])
  const key = rows[0]!.key
  storage.seed('originals', `f/${key}/original.jpg`)
  storage.seed('web', `w1/${key}/640.webp`)
  await settle()
  return { id, key, storage }
}

const op = (call: string, values: readonly unknown[]) => owner.query(`select ${call}`, [...values])

async function claimDeletion(): Promise<string> {
  const [job] = await runner.asRunner((tx) =>
    tx.query<{ job_id: string }>(sql`select job_id from private.claim_jobs(array['delete_files'], 1)`),
  )
  return job!.job_id
}

const mayDelete = async (job: string) =>
  (await runner.asRunner((tx) => tx.query<{ go: boolean }>(sql`select private.start_deleting_files(${job}) as go`)))[0]!.go

describe('the runner\'s last look before deleting files', () => {
  it('says yes for a removed picture\'s job that this runner holds', async () => {
    const { id } = await picture()
    await op('ops.remove_picture($1, $2, $3, $4)', [id, 'other', 'Testing.', 'sahor'])
    expect(await mayDelete(await claimDeletion())).toBe(true)
  })

  it('says no, and cancels the job, when the picture was quarantined after the job was claimed', async () => {
    const { id } = await picture()
    await op('ops.remove_picture($1, $2, $3, $4)', [id, 'other', 'Testing.', 'sahor'])
    const job = await claimDeletion()
    await op('ops.quarantine_picture($1, $2, $3)', [id, 'It turned out to be evidence.', 'justin'])
    expect(await mayDelete(job)).toBe(false)
    const { rows } = await owner.query('select status, leased_until from public.outbox where id = $1', [job])
    expect(rows).toEqual([{ status: 'cancelled', leased_until: null }])
  })

  it('lets the operators cancel a job whose runner stopped and whose lease ran out, but not one still held', async () => {
    const { id } = await picture()
    await op('ops.remove_picture($1, $2, $3, $4)', [id, 'other', 'Testing.', 'sahor'])
    const job = await claimDeletion()
    expect(await errorCodeOf(op('ops.cancel_job($1, $2, $3)', [job, 'Stuck.', 'sahor']))).toBe('22023')
    await owner.query(`update public.outbox set leased_until = now() - interval '1 second' where id = $1`, [job])
    await op('ops.cancel_job($1, $2, $3)', [job, 'Stuck.', 'sahor'])
    const { rows } = await owner.query('select status from public.outbox where id = $1', [job])
    expect(rows).toEqual([{ status: 'cancelled' }])
  })

  it('cancels an erased picture\'s waiting hide, show and quarantine jobs, leaving the deletions', async () => {
    const { id } = await picture()
    await op('ops.hide_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    await owner.query('begin')
    await owner.query('delete from public.image_files where image_id = $1', [id])
    await owner.query('delete from public.images where id = $1', [id])
    await owner.query('commit')
    const { rows } = await owner.query(
      `select kind, status from public.outbox where payload ->> 'image_id' = $1 and kind <> 'delete_cached' order by id`,
      [id],
    )
    expect(rows).toEqual([
      { kind: 'hide_files', status: 'cancelled' },
      { kind: 'delete_files', status: 'pending' },
    ])
  })

  it('says no for a job that isn\'t running, isn\'t a deletion, or whose lease ran out', async () => {
    const { id } = await picture()
    await op('ops.hide_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    const { rows: hide } = await owner.query<{ id: string }>(
      `select id from public.outbox where kind = 'hide_files' and payload ->> 'image_id' = $1`,
      [id],
    )
    expect(await mayDelete(hide[0]!.id)).toBe(false)
    expect(await mayDelete('999999999')).toBe(false)

    const other = await picture()
    await op('ops.remove_picture($1, $2, $3, $4)', [other.id, 'other', 'Testing.', 'sahor'])
    const job = await claimDeletion()
    await owner.query(`update public.outbox set leased_until = now() - interval '1 second' where id = $1`, [job])
    expect(await mayDelete(job)).toBe(false)
  })
})

describe('a run with storage', () => {
  it('takes a hidden picture\'s web sizes out of public view and Cloudflare\'s cache, and puts a restored one\'s back', async () => {
    const { id, key, storage } = await picture()
    const imageCache = memoryImageCache(storage)
    await op('ops.hide_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache })
    expect(summary.failed).toBe(0)
    expect(storage.all().filter((name) => !name.startsWith('record:'))).toEqual([
      `originals:f/${key}/original.jpg`,
      `originals:hidden/w1/${key}/640.webp`,
    ])
    // Its address answers "not found": the file left the public bucket, and then Cloudflare's copies went.
    expect(imageCache.cleared).toEqual([{ keys: [key], stillPublic: [] }])
    await op('ops.restore_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    await runOutbox(runner, async () => {}, { storage, imageCache })
    expect(storage.all().filter((name) => name.startsWith('web:'))).toEqual([`web:w1/${key}/640.webp`])
    expect(imageCache.cleared[1]).toEqual({ keys: [key], stillPublic: [`web:w1/${key}/640.webp`] })
  })

  it('deletes a removed picture\'s files, and moves a quarantined one\'s to the evidence bucket', async () => {
    const removed = await picture()
    await op('ops.remove_picture($1, $2, $3, $4)', [removed.id, 'other', 'Testing.', 'sahor'])
    const removedCache = memoryImageCache(removed.storage)
    await runOutbox(runner, async () => {}, { storage: removed.storage, imageCache: removedCache })
    expect(removed.storage.all().filter((name) => !name.startsWith('record:'))).toEqual([])
    expect(removedCache.cleared).toEqual([{ keys: [removed.key], stillPublic: [] }])

    const held = await picture()
    await op('ops.quarantine_picture($1, $2, $3)', [held.id, 'Testing.', 'sahor'])
    const heldCache = memoryImageCache(held.storage)
    await runOutbox(runner, async () => {}, { storage: held.storage, imageCache: heldCache })
    expect(held.storage.all().filter((name) => !name.startsWith('record:'))).toEqual([
      `evidence:f/${held.key}/original.jpg`,
      `evidence:w1/${held.key}/640.webp`,
    ])
    expect(heldCache.cleared).toEqual([{ keys: [held.key], stillPublic: [] }])
  })

  it('never deletes the files of a picture removed and then quarantined', async () => {
    const { id, key, storage } = await picture()
    await op('ops.remove_picture($1, $2, $3, $4)', [id, 'other', 'Testing.', 'sahor'])
    await op('ops.quarantine_picture($1, $2, $3)', [id, 'It turned out to be evidence.', 'sahor'])
    await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(storage.all()).toContain(`evidence:f/${key}/original.jpg`)
    expect(storage.calls.filter((call) => call.startsWith('remove evidence'))).toEqual([])
  })

  it('copies each change to the record bucket once, in order, and marks it copied', async () => {
    const { id, storage } = await picture()
    await op('ops.hide_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    const waiting = await owner.query<{ seq: string }>('select seq from public.visibility_events where copied_at is null order by seq')
    expect(waiting.rows.length).toBeGreaterThan(0)
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(summary.eventsCopied).toBe(waiting.rows.length)
    const copies = storage.all().filter((name) => name.startsWith('record:'))
    expect(copies).toEqual(waiting.rows.map((row) => `record:events/${row.seq.padStart(18, '0')}.json`))
    const last = JSON.parse(storage.peek('record', copies.at(-1)!.slice('record:'.length))!)
    expect(last).toMatchObject({ kind: 'status', targetType: 'image', targetId: id, oldValue: 'live', newValue: 'hidden' })
    const left = await owner.query('select 1 from public.visibility_events where copied_at is null')
    expect(left.rowCount).toBe(0)
    // Nothing more to copy on the next run.
    expect((await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })).eventsCopied).toBe(0)
  })

  it('leaves file jobs and the record waiting where storage isn\'t set up', async () => {
    const { id } = await picture()
    await op('ops.hide_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    await runOutbox(runner, async () => {})
    const { rows } = await owner.query(`select status from public.outbox where kind = 'hide_files' and payload ->> 'image_id' = $1`, [id])
    expect(rows).toEqual([{ status: 'pending' }])
  })

  it('leaves file jobs waiting where Cloudflare\'s cache can\'t be cleared, leaving the files where they are', async () => {
    const { id, key, storage } = await picture()
    await op('ops.hide_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    await runOutbox(runner, async () => {}, { storage })
    const { rows } = await owner.query(`select status from public.outbox where kind = 'hide_files' and payload ->> 'image_id' = $1`, [id])
    expect(rows).toEqual([{ status: 'pending' }])
    expect(storage.all()).toContain(`web:w1/${key}/640.webp`)
  })
})

describe('the queue\'s health, with storage', () => {
  it('counts file jobs and the record of changes only where storage is set up', async () => {
    const { id } = await picture()
    await op('ops.hide_picture($1, $2, $3)', [id, 'Testing.', 'sahor'])
    await owner.query(`update public.outbox set status = 'done', done_at = now() where kind = 'delete_cached' and status = 'pending'`)
    await owner.query(`update public.outbox set run_after = now() - interval '11 minutes' where kind = 'hide_files' and status = 'pending'`)
    expect(await readQueueHealth(runner)).toEqual({ oldestWaitingMinutes: 0, failedJobs: 0, oldestEventMinutes: 0 })
    const withStorage = await readQueueHealth(runner, true)
    expect(withStorage.oldestWaitingMinutes).toBe(11)
    expect(withStorage.oldestEventMinutes).toBe(0)
  })
})

describe('the record\'s functions', () => {
  it('are the runner\'s alone, take sensible amounts, and never change what a record says', async () => {
    await settle()
    expect(await errorCodeOf(runner.asRunner((tx) => tx.query(sql`select seq from private.events_to_copy(0)`)))).toBe('22023')
    expect(await errorCodeOf(runner.asRunner((tx) => tx.query(sql`select private.mark_events_copied(array[]::bigint[])`)))).toBe('22023')
    expect(await errorCodeOf(runner.asRunner((tx) => tx.query(sql`select seq from public.visibility_events`)))).toBe(permissionDenied)
    // Marking again changes nothing: copied_at is set once.
    const { rows } = await owner.query<{ seq: string; copied_at: Date }>('select seq, copied_at from public.visibility_events order by seq desc limit 1')
    const [again] = await runner.asRunner((tx) =>
      tx.query<{ marked: number }>(sql`select private.mark_events_copied(${[rows[0]!.seq]}::bigint[]) as marked`),
    )
    expect(again).toEqual({ marked: 0 })
  })
})

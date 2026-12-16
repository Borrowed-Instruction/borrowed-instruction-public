// The outbox runner against the local Supabase: its own connection (bi_jobs, switched to
// outbox_runner), a real run of the queue, the queue's health, and the operators' functions for
// jobs that failed for good.
import { randomBytes } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRunnerDatabase, sql, type RunnerDatabase } from '../../src/server/db/database.js'
import { readQueueHealth, runOutbox } from '../../src/server/jobs/outbox.js'
import { closeLogin, connectAsOwner, errorCodeOf, openLogin, permissionDenied } from './helpers.js'

let owner: pg.Client
let runner: RunnerDatabase

beforeAll(async () => {
  owner = await connectAsOwner()
  runner = createRunnerDatabase({ connectionString: await openLogin(owner, 'bi_jobs') })
})

afterAll(async () => {
  await runner?.close()
  await closeLogin(owner, 'bi_jobs')
  await owner.end()
})

// An empty queue, then the given cache deletions waiting.
async function queueOf(...tagSets: string[][]): Promise<string[]> {
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status <> 'done'`)
  const ids: string[] = []
  for (const tags of tagSets) {
    const { rows } = await owner.query<{ id: string }>(
      `insert into public.outbox (kind, payload, idempotency_key) values ('delete_cached', $1, $2) returning id`,
      [JSON.stringify({ tags }), `test:${randomBytes(6).toString('hex')}`],
    )
    ids.push(rows[0]!.id)
  }
  return ids
}

describe('the runner\'s connection', () => {
  it('runs as outbox_runner, and reaches only its functions: not tables, not Supabase Auth', async () => {
    const [who] = await runner.asRunner((tx) => tx.query<{ role: string }>(sql`select current_user as role`))
    expect(who).toEqual({ role: 'outbox_runner' })
    for (const query of [
      sql`select id from public.outbox`,
      sql`select id from public.images`,
      sql`select private.is_active_curator()`,
      sql`select auth.uid()`,
    ]) {
      expect(await errorCodeOf(runner.asRunner((tx) => tx.query(query)))).toBe(permissionDenied)
    }
  })
})

describe('a run', () => {
  it('deletes the waiting cache answers, finishes the jobs and leaves file jobs waiting', async () => {
    const ids = await queueOf(['image:1', 'home'], ['label:2'])
    const { rows: fileJob } = await owner.query<{ id: string }>(
      `insert into public.outbox (kind, payload, idempotency_key) values ('hide_files', '{"image_id": 1, "keys": []}', $1) returning id`,
      [`test:${randomBytes(6).toString('hex')}`],
    )
    const deleted: string[][] = []
    const summary = await runOutbox(runner, async (tags) => {
      deleted.push([...tags])
    })
    // A batch comes back in no set order; takedowns are claimed first.
    expect(deleted.map((tags) => tags.join(' ')).sort()).toEqual(['image:1 home', 'label:2'])
    expect(summary).toMatchObject({ done: 2, failed: 0 })
    const states = await owner.query<{ id: string; status: string }>(
      'select id, status from public.outbox where id = any($1::bigint[]) order by id',
      [[...ids, fileJob[0]!.id]],
    )
    expect(states.rows.map((row) => row.status)).toEqual(['done', 'done', 'pending'])
  })

  it('marks a job failed this time when deleting fails, to try again later', async () => {
    const [id] = await queueOf(['image:9'])
    await runOutbox(runner, async () => {
      throw new Error('Vercel said no.')
    })
    const { rows } = await owner.query('select status, last_error from public.outbox where id = $1', [id])
    expect(rows).toEqual([{ status: 'pending', last_error: 'Vercel said no.' }])
  })
})

describe('the queue\'s health', () => {
  it('reports how long the oldest job has waited, and how many failed for good', async () => {
    const [late, broken] = await queueOf(['home'], ['home'])
    await owner.query(`update public.outbox set run_after = now() - interval '12 minutes' where id = $1`, [late])
    await owner.query(`update public.outbox set status = 'failed' where id = $1`, [broken])
    expect(await readQueueHealth(runner)).toEqual({ oldestWaitingMinutes: 12, failedJobs: 1, oldestEventMinutes: 0 })
    // Nothing waiting, but a job failed for good still needs an operator.
    await owner.query(`update public.outbox set status = 'done', done_at = now() where id = $1`, [late])
    expect(await readQueueHealth(runner)).toEqual({ oldestWaitingMinutes: 0, failedJobs: 1, oldestEventMinutes: 0 })
  })

  it('lets the operators retry or cancel a job that failed for good, logging it', async () => {
    const [first, second] = await queueOf(['home'], ['home'])
    await owner.query(`update public.outbox set status = 'failed', attempts = 8 where id = any($1::bigint[])`, [[first, second]])
    const answer = async (call: string, values: unknown[]) =>
      (await owner.query<{ answer: string }>(`select ${call} as answer`, values)).rows[0]!.answer
    await answer('ops.retry_job($1, $2, $3)', [first, 'Vercel is back.', 'sahor'])
    await answer('ops.cancel_job($1, $2, $3)', [second, 'Not needed any more.', 'justin'])
    const { rows } = await owner.query('select status, attempts from public.outbox where id = any($1::bigint[]) order by id', [
      [first, second],
    ])
    expect(rows).toEqual([
      { status: 'pending', attempts: 0 },
      { status: 'cancelled', attempts: 8 },
    ])
    const logged = await owner.query(
      `select action, operator from public.moderation_log where target_type = 'outbox_job' and target_id = any($1::bigint[]) order by id`,
      [[first, second]],
    )
    expect(logged.rows).toEqual([
      { action: 'retry_job', operator: 'sahor' },
      { action: 'cancel_job', operator: 'justin' },
    ])
    expect(await errorCodeOf(answer('ops.retry_job($1, $2, $3)', [first, 'Again.', 'sahor']))).toBe('22023')
  })

  it('lets the operators queue deleting chosen cached answers, first in line', async () => {
    await queueOf(['home'])
    const { rows } = await owner.query<{ answer: string }>(
      `select ops.delete_cached(array['define:mirror', 'home'], 'Proving the runner.', 'sahor') as answer`,
    )
    expect(rows[0]!.answer).toMatch(/^Queued as job \d+/)
    const [first] = await runner.asRunner((tx) =>
      tx.query<{ payload: { tags: string[] } }>(sql`select payload from private.claim_jobs(array['delete_cached'], 1)`),
    )
    expect(first!.payload.tags).toEqual(['define:mirror', 'home'])
    expect(
      await errorCodeOf(owner.query(`select ops.delete_cached(array['bad tag!'], 'x', 'sahor')`)),
    ).toBe('22023')
  })
})

// The outbox runner's way in: the schedule caller and the scheduler's secret, the run route's work,
// and /api/health watching the queue. The database's side is in tests/db/runner.test.ts.
import { describe, expect, it } from 'vitest'
import { buildApp, type Services } from '../../src/server/app.js'
import type { RunnerDatabase, Transaction } from '../../src/server/db/database.js'
import type { Sql } from '../../src/server/db/sql.js'
import { deleteCachedByTag, purgeAvailable } from '../../src/server/cache-purge.js'
import { runOutbox } from '../../src/server/jobs/outbox.js'
import { defineRoute } from '../../src/server/routes/define-route.js'
import { routes } from '../../src/server/routes/index.js'
import { isScheduleCall } from '../../src/server/schedule.js'
import { testSettings } from './helpers.js'
import { memoryImageCache, memoryStorage } from '../memory-storage.js'

const secret = 'x'.repeat(40)

type Job = { job_id: string; kind: string; payload: unknown }

// A stand-in for the runner's database: hands out the jobs given, and records what was finished,
// failed and cleaned.
function fakeRunner(
  batches: Job[][],
  health = { oldest_waiting_minutes: 0, failed_jobs: 0 },
  { fileJobs = [] as Job[], events = [] as object[], mayDelete = true, eventMinutes = 0 } = {},
) {
  const calls = {
    finished: [] as string[],
    failed: [] as [string, string][],
    cleanups: 0,
    healthChecks: 0,
    claims: [] as string[],
    marked: [] as string[],
  }
  const tx: Transaction = {
    async query<R>(query: Sql) {
      const text = query.text
      if (text.includes('claim_jobs')) {
        calls.claims.push((query.values[0] as string[]).join(','))
        // Batches are for cache deletions; file jobs come from their own list, one at a time.
        if ((query.values[0] as string[]).includes('delete_cached')) return (batches.shift() ?? []) as R[]
        return (fileJobs.length > 0 ? [fileJobs.shift()] : []) as R[]
      }
      if (text.includes('start_deleting_files')) return [{ go: mayDelete }] as R[]
      if (text.includes('events_to_copy')) return events.splice(0) as R[]
      if (text.includes('mark_events_copied')) calls.marked.push(...(query.values[0] as string[]))
      if (text.includes('events_waiting_minutes')) return [{ minutes: eventMinutes }] as R[]
      if (text.includes('finish_job')) calls.finished.push(String(query.values[0]))
      if (text.includes('fail_job')) calls.failed.push([String(query.values[0]), String(query.values[1])])
      if (text.includes('run_cleanups')) {
        calls.cleanups += 1
        return [{ readings_erased: 1, draws_deleted: 2, limits_pruned: 3, pictures_erased: 4 }] as R[]
      }
      if (text.includes('queue_health')) {
        calls.healthChecks += 1
        return [health] as R[]
      }
      return []
    },
  }
  const runner: RunnerDatabase = { asRunner: (work) => work(tx), close: async () => {} }
  return { runner, calls }
}

function appFor(services: Partial<Services>) {
  return buildApp(routes, testSettings, { auth: null, db: null, ...services })
}

const job = (id: number, tags: string[]): Job => ({ job_id: String(id), kind: 'delete_cached', payload: { tags } })

describe('the schedule caller', () => {
  it('opens the run route to the scheduler\'s secret alone', async () => {
    const { runner } = fakeRunner([])
    const app = appFor({ runner, cronSecret: secret, deleteCached: async () => {} })
    expect((await app.request('/api/jobs/run')).status).toBe(401)
    expect((await app.request('/api/jobs/run', { headers: { Authorization: `Bearer ${'y'.repeat(40)}` } })).status).toBe(401)
    expect((await app.request('/api/jobs/run', { headers: { Authorization: secret } })).status).toBe(401)
    const allowed = await app.request('/api/jobs/run', { headers: { Authorization: `Bearer ${secret}` } })
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('cache-control')).toBe('private, no-store')
  })

  it('answers 503 where the runner isn\'t set up, whatever is sent', async () => {
    const app = appFor({})
    expect((await app.request('/api/jobs/run', { headers: { Authorization: `Bearer ${secret}` } })).status).toBe(503)
  })

  it('compares the secret without giving it away', () => {
    expect(isScheduleCall(`Bearer ${secret}`, secret)).toBe(true)
    expect(isScheduleCall(`Bearer ${secret}x`, secret)).toBe(false)
    expect(isScheduleCall(undefined, secret)).toBe(false)
    expect(isScheduleCall('Bearer ', '')).toBe(false)
  })

  it('is only ever a GET, never cached', () => {
    const handler = () => null
    expect(() => defineRoute({ method: 'POST', path: '/api/test/run', caller: 'schedule', handler })).toThrow('a schedule route is a GET')
    expect(() =>
      defineRoute({ method: 'GET', path: '/api/test/run', caller: 'schedule', cache: { seconds: 60, tags: () => ['x'] }, handler }),
    ).toThrow()
  })
})

describe('the route table', () => {
  it('lists exactly one schedule route: the only GET that changes things', () => {
    expect(routes.filter((route) => route.caller === 'schedule').map((route) => `${route.method} ${route.path}`)).toEqual([
      'GET /api/jobs/run',
    ])
  })

  it('lets only /api/health check the queue', () => {
    expect(routes.filter((route) => route.checksQueue).map((route) => `${route.method} ${route.path}`)).toEqual(['GET /api/health'])
    const handler = () => null
    expect(() => defineRoute({ method: 'GET', path: '/api/test/q', caller: 'curator', checksQueue: true, handler })).toThrow()
    expect(() => defineRoute({ method: 'POST', path: '/api/test/q', caller: 'visitor', checksQueue: true, handler })).toThrow()
  })
})

describe('a run', () => {
  it('deletes each job\'s cached answers, finishes it, and runs the clean-ups', async () => {
    const { runner, calls } = fakeRunner([[job(1, ['image:1', 'home']), job(2, ['label:3', 'home', 'home'])]])
    const deleted: string[][] = []
    const summary = await runOutbox(runner, async (tags) => {
      deleted.push([...tags])
    })
    expect(deleted).toEqual([['image:1', 'home'], ['label:3', 'home']])
    expect(calls.finished).toEqual(['1', '2'])
    expect(summary).toEqual({ done: 2, failed: 0, readingsErased: 1, drawsDeleted: 2, limitsPruned: 3, picturesErased: 4, eventsCopied: 0 })
  })

  it('fails a job whose deletion fails, or whose tags aren\'t ones the CDN takes, and goes on', async () => {
    const { runner, calls } = fakeRunner([[job(1, ['image:1']), job(2, ['bad tag!']), job(3, ['image:3'])]])
    const summary = await runOutbox(runner, async (tags) => {
      if (tags.includes('image:1')) throw new Error('Vercel said no.')
    })
    expect(calls.failed.map(([id]) => id)).toEqual(['1', '2'])
    expect(calls.failed[0]![1]).toBe('Vercel said no.')
    expect(calls.finished).toEqual(['3'])
    expect(summary).toMatchObject({ done: 1, failed: 2 })
  })

  it('deletes many tags in batches the CDN accepts, however many labels a picture carries', async () => {
    const tags = Array.from({ length: 150 }, (_, i) => `label:${i}`)
    const { runner } = fakeRunner([[job(1, tags)]])
    const sizes: number[] = []
    await runOutbox(runner, async (batch) => {
      sizes.push(batch.length)
    })
    expect(sizes).toEqual([64, 64, 22])

    const crowded = Array.from({ length: 3000 }, (_, i) => `label:${i}`)
    const { runner: many, calls } = fakeRunner([[job(2, crowded)]])
    let deleted = 0
    await runOutbox(many, async (batch) => {
      deleted += batch.length
    })
    expect(deleted).toBe(3000)
    expect(calls.finished).toEqual(['2'])
  })

  it('gives up on a deletion that takes too long, failing that job, and goes on', async () => {
    const { runner, calls } = fakeRunner([[job(1, ['image:1']), job(2, ['image:2'])]])
    const summary = await runOutbox(
      runner,
      (tags) => (tags.includes('image:1') ? new Promise<void>(() => {}) : Promise.resolve()),
      { deletionTimeoutMs: 20 },
    )
    expect(calls.failed).toEqual([['1', 'Deleting cached answers took over 0.02 seconds.']])
    expect(summary).toMatchObject({ done: 1, failed: 1 })
  })

  it('stops before the next job once its time is spent, leaving the rest to be claimed again', async () => {
    const { runner, calls } = fakeRunner([[job(1, ['home']), job(2, ['home']), job(3, ['home'])]])
    // The clock is read at the start, before claiming, and before each job.
    const times = [0, 0, 0, 0, 30_000]
    const summary = await runOutbox(runner, async () => {}, { now: () => times.shift() ?? 60_000, budgetMs: 20_000 })
    expect(calls.finished).toEqual(['1', '2'])
    expect(summary.done).toBe(2)
  })

  it('keeps claiming while there are full batches and time left, then stops', async () => {
    const full = Array.from({ length: 50 }, (_, i) => job(i + 1, ['home']))
    const { runner, calls } = fakeRunner([full, full, [job(99, ['home'])]])
    let clock = 0
    const summary = await runOutbox(runner, async () => {}, { now: () => (clock += 1), budgetMs: 1_000_000 })
    expect(summary.done).toBe(101)
    expect(calls.cleanups).toBe(1)

    // Time runs out after the first round: the second full batch waits for the next run.
    const { runner: slow } = fakeRunner([full, full])
    // The start, the first claim and the first batch's 50 jobs are in time; the next claim isn't.
    let reads = 0
    const cut = await runOutbox(slow, async () => {}, { now: () => (reads++ < 52 ? 0 : 30_000), budgetMs: 20_000 })
    expect(cut.done).toBe(50)
  })
})

describe('a run with storage', () => {
  const key = 'c'.repeat(32)
  const event = (seq: number) => ({
    seq: String(seq),
    kind: 'status',
    target_type: 'image',
    target_id: '12',
    old_value: 'live',
    new_value: 'hidden',
    created_at: '2026-11-09T12:00:00.000Z',
  })

  it('leaves file jobs and the record alone where storage isn\'t set up', async () => {
    const { runner, calls } = fakeRunner([], undefined, { fileJobs: [{ job_id: '5', kind: 'hide_files', payload: { keys: [key] } }], events: [event(1)] })
    const summary = await runOutbox(runner, async () => {})
    expect(calls.claims).toEqual(['delete_cached'])
    expect(calls.marked).toEqual([])
    expect(summary).toMatchObject({ done: 0, eventsCopied: 0 })
  })

  it('does the file jobs after the cached answers, one at a time, and finishes each', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    const { runner, calls } = fakeRunner([[job(1, ['image:1'])]], undefined, {
      fileJobs: [
        { job_id: '5', kind: 'hide_files', payload: { image_id: 1, keys: [key], from: 'live', to: 'hidden' } },
        { job_id: '6', kind: 'show_files', payload: { image_id: 1, keys: [key] } },
      ],
    })
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(calls.finished).toEqual(['1', '5', '6'])
    expect(calls.claims[0]).toBe('delete_cached')
    expect(calls.claims[1]).toBe('hide_files,show_files,delete_files,quarantine_files')
    expect(storage.all()).toEqual([`web:w1/${key}/640.webp`])
    expect(summary).toMatchObject({ done: 3, failed: 0 })
  })

  it('clears Cloudflare\'s copies once a run, for every file its jobs moved, and only then finishes them', async () => {
    const second = 'e'.repeat(32)
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    storage.seed('web', `w1/${second}/640.webp`)
    const { runner, calls } = fakeRunner([], undefined, {
      fileJobs: [
        { job_id: '5', kind: 'hide_files', payload: { image_id: 1, keys: [key] } },
        { job_id: '6', kind: 'delete_files', payload: { image_id: 2, keys: [second] } },
      ],
    })
    const memory = memoryImageCache(storage)
    let finishedBeforeClearing = -1
    const imageCache = {
      clear: async (keys: readonly string[]) => {
        finishedBeforeClearing = calls.finished.length
        await memory.clear(keys)
      },
    }
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache })
    // One call to Cloudflare for both, after both files left the public bucket; then both finished.
    expect(memory.cleared).toEqual([{ keys: [key, second], stillPublic: [] }])
    expect(finishedBeforeClearing).toBe(0)
    expect(calls.finished).toEqual(['5', '6'])
    expect(summary).toMatchObject({ done: 2, failed: 0 })
  })

  it('fails every job of the run when Cloudflare refuses, so each is tried again', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    const imageCache = memoryImageCache(storage)
    imageCache.failNext()
    const { runner, calls } = fakeRunner([], undefined, {
      fileJobs: [
        { job_id: '5', kind: 'hide_files', payload: { image_id: 1, keys: [key] } },
        { job_id: '6', kind: 'show_files', payload: { image_id: 3, keys: ['f'.repeat(32)] } },
      ],
    })
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache })
    const refused = 'Cloudflare didn\'t clear its cache (HTTP 429, code 1134).'
    expect(calls.failed).toEqual([['5', refused], ['6', refused]])
    expect(calls.finished).toEqual([])
    expect(summary).toMatchObject({ done: 0, failed: 2 })
    // Tried again: nothing left to move, and the cache is cleared this time.
    const again = fakeRunner([], undefined, { fileJobs: [{ job_id: '5', kind: 'hide_files', payload: { image_id: 1, keys: [key] } }] })
    await runOutbox(again.runner, async () => {}, { storage, imageCache })
    expect(again.calls.finished).toEqual(['5'])
    expect(imageCache.cleared).toEqual([{ keys: [key], stillPublic: [] }])
  })

  it('still clears what a deletion the database stopped took out of the public bucket', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    const imageCache = memoryImageCache(storage)
    let asked = 0
    const { runner, calls } = fakeRunner([], undefined, { fileJobs: [{ job_id: '5', kind: 'delete_files', payload: { keys: [key] } }] })
    // The database lets the web sizes go, then stops the rest (a hold was set meanwhile).
    const tx = runner.asRunner
    runner.asRunner = (work) =>
      tx((inner) =>
        work({
          query: async (query) => (query.text.includes('start_deleting_files') ? [{ go: (asked += 1) < 2 }] : inner.query(query)),
        } as typeof inner),
      )
    await runOutbox(runner, async () => {}, { storage, imageCache })
    expect(imageCache.cleared).toEqual([{ keys: [key], stillPublic: [] }])
    expect(calls.finished).toEqual([])
    expect(calls.failed).toEqual([])
  })

  it('leaves file jobs waiting where Cloudflare\'s cache can\'t be cleared, but still copies the record', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    const { runner, calls } = fakeRunner([], undefined, {
      fileJobs: [{ job_id: '5', kind: 'hide_files', payload: { keys: [key] } }],
      events: [event(7)],
    })
    const summary = await runOutbox(runner, async () => {}, { storage })
    expect(calls.claims).toEqual(['delete_cached'])
    expect(storage.all()).toEqual([`record:events/000000000000000007.json`, `web:w1/${key}/640.webp`])
    expect(summary).toMatchObject({ done: 0, eventsCopied: 1 })
  })

  it('fails a file job that R2 refuses, or whose payload is wrong, and goes on', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    storage.failNext('list')
    const { runner, calls } = fakeRunner([], undefined, {
      fileJobs: [
        { job_id: '5', kind: 'hide_files', payload: { keys: [key] } },
        { job_id: '6', kind: 'hide_files', payload: { keys: ['../nope'] } },
        { job_id: '7', kind: 'hide_files', payload: { keys: [key] } },
      ],
    })
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(calls.failed.map(([id]) => id)).toEqual(['5', '6'])
    expect(calls.failed[0]![1]).toBe('R2 said no to list.')
    expect(calls.finished).toEqual(['7'])
    expect(summary).toMatchObject({ done: 1, failed: 2 })
  })

  it('neither deletes, finishes nor fails a deletion the database stopped', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    const { runner, calls } = fakeRunner([], undefined, {
      fileJobs: [{ job_id: '5', kind: 'delete_files', payload: { image_id: 1, keys: [key] } }],
      mayDelete: false,
    })
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(storage.all()).toEqual([`web:w1/${key}/640.webp`])
    expect(calls.finished).toEqual([])
    expect(calls.failed).toEqual([])
    expect(summary).toMatchObject({ done: 0, failed: 0 })
  })

  it('gives up on a file job that takes too long: it can do no more, and keeps its lease so the picture stays locked', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    let release = (_keys: string[]) => {}
    const list = storage.list
    let lists = 0
    // The first listing hangs until released; by then the job has been given up on.
    storage.list = (...args) => (++lists === 1 ? new Promise((resolve) => (release = resolve)) : list(...args))
    const { runner, calls } = fakeRunner([], undefined, { fileJobs: [{ job_id: '5', kind: 'hide_files', payload: { keys: [key] } }] })
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage), fileJobTimeoutMs: 20 })
    expect(summary).toMatchObject({ done: 0, failed: 1 })
    // Neither finished nor failed in the database: the lease runs out by itself.
    expect(calls.finished).toEqual([])
    expect(calls.failed).toEqual([])
    // The hung call answers at last, and the job goes no further.
    release([`w1/${key}/640.webp`])
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(storage.all()).toEqual([`web:w1/${key}/640.webp`])
    expect(lists).toBe(1)
  })

  it('keeps part of each run for file jobs and the record, however slow the cache deletions', async () => {
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    const { runner, calls } = fakeRunner([[job(1, ['home']), job(2, ['home']), job(3, ['home'])]], undefined, {
      fileJobs: [{ job_id: '5', kind: 'hide_files', payload: { keys: [key] } }],
      events: [event(7)],
    })
    // Each cache deletion takes 5 of the run's 20 seconds; they get 8, so two run and the third waits.
    let clock = 0
    const summary = await runOutbox(runner, async () => void (clock += 5_000), { storage, imageCache: memoryImageCache(storage), now: () => clock, budgetMs: 20_000 })
    expect(calls.finished).toEqual(['1', '2', '5'])
    expect(summary.eventsCopied).toBe(1)
  })

  it('copies the record of changes out, one object each, and marks them', async () => {
    const storage = memoryStorage()
    const { runner, calls } = fakeRunner([], undefined, { events: [event(7), event(8)] })
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(storage.all()).toEqual(['record:events/000000000000000007.json', 'record:events/000000000000000008.json'])
    expect(JSON.parse(storage.peek('record', 'events/000000000000000007.json')!)).toEqual({
      seq: '7',
      kind: 'status',
      targetType: 'image',
      targetId: '12',
      oldValue: 'live',
      newValue: 'hidden',
      createdAt: '2026-11-09T12:00:00.000Z',
    })
    expect(calls.marked).toEqual(['7', '8'])
    expect(summary.eventsCopied).toBe(2)
  })

  it('marks a change whose same copy was already there, written by a run that stopped', async () => {
    const storage = memoryStorage()
    const first = fakeRunner([], undefined, { events: [event(7)] })
    await runOutbox(first.runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    const again = fakeRunner([], undefined, { events: [event(7)] })
    const summary = await runOutbox(again.runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(again.calls.marked).toEqual(['7'])
    expect(summary.eventsCopied).toBe(1)
  })

  it('stops at a different change under the same number, as after a restore, and marks nothing', async () => {
    const storage = memoryStorage()
    storage.seed('record', 'events/000000000000000007.json', 'another change')
    const { runner, calls } = fakeRunner([], undefined, { events: [event(7), event(8)] })
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(storage.peek('record', 'events/000000000000000007.json')).toBe('another change')
    expect(calls.marked).toEqual([])
    expect(summary.eventsCopied).toBe(0)
    expect(calls.cleanups).toBe(1)
  })

  it('marks what it copied before a failure, still runs the clean-ups, and tries the rest next time', async () => {
    const storage = memoryStorage()
    const { runner, calls } = fakeRunner([], undefined, { events: [event(7), event(8)] })
    const put = storage.putNew
    let puts = 0
    storage.putNew = (...args) => (++puts === 2 ? Promise.reject(new Error('R2 said no.')) : put(...args))
    const summary = await runOutbox(runner, async () => {}, { storage, imageCache: memoryImageCache(storage) })
    expect(calls.marked).toEqual(['7'])
    expect(calls.cleanups).toBe(1)
    expect(summary.eventsCopied).toBe(0)
  })
})

describe('deleting cached answers', () => {
  const contextKey = Symbol.for('@vercel/request-context')
  const global = globalThis as unknown as Record<symbol, unknown>

  it('refuses where Vercel\'s purge API is missing, so the job fails rather than pretending', async () => {
    expect(purgeAvailable()).toBe(false)
    await expect(deleteCachedByTag(['home'])).rejects.toThrow('purge API isn\'t available here')
  })

  it('deletes through the purge API where Vercel offers it', async () => {
    const deleted: unknown[] = []
    global[contextKey] = { get: () => ({ purge: { dangerouslyDeleteByTag: async (tags: unknown) => void deleted.push(tags) } }) }
    try {
      expect(purgeAvailable()).toBe(true)
      await deleteCachedByTag(['image:1', 'home'])
      expect(deleted).toEqual([['image:1', 'home']])
    } finally {
      delete global[contextKey]
    }
  })
})

describe('GET /api/health', () => {
  it('asks the database at most once in 30 seconds on each instance', async () => {
    const { runner, calls } = fakeRunner([])
    const app = appFor({ runner, cronSecret: secret })
    for (let i = 0; i < 5; i += 1) expect((await app.request('/api/health')).status).toBe(200)
    expect(calls.healthChecks).toBe(1)
  })

  it('answers ok where the runner isn\'t set up', async () => {
    expect((await appFor({}).request('/api/health')).status).toBe(200)
  })

  it('answers ok while the queue keeps up, and degraded when a job waits 10 minutes or fails for good', async () => {
    const healthy = fakeRunner([], { oldest_waiting_minutes: 9, failed_jobs: 0 }).runner
    expect((await appFor({ runner: healthy, cronSecret: secret }).request('/api/health')).status).toBe(200)
    const late = fakeRunner([], { oldest_waiting_minutes: 10, failed_jobs: 0 }).runner
    const stuck = await appFor({ runner: late, cronSecret: secret }).request('/api/health')
    expect(stuck.status).toBe(503)
    expect(await stuck.json()).toEqual({ error: 'Degraded: the job queue needs attention.' })
    const failing = fakeRunner([], { oldest_waiting_minutes: 0, failed_jobs: 1 }).runner
    expect((await appFor({ runner: failing, cronSecret: secret }).request('/api/health')).status).toBe(503)
  })

  it('watches the record of changes too, but only where storage is set up', async () => {
    const behind = () => fakeRunner([], undefined, { eventMinutes: 10 }).runner
    expect((await appFor({ runner: behind(), cronSecret: secret }).request('/api/health')).status).toBe(200)
    expect((await appFor({ runner: behind(), cronSecret: secret, storage: memoryStorage() }).request('/api/health')).status).toBe(503)
    const inTime = fakeRunner([], undefined, { eventMinutes: 9 }).runner
    expect((await appFor({ runner: inTime, cronSecret: secret, storage: memoryStorage() }).request('/api/health')).status).toBe(200)
  })

  it('hands storage only to the schedule route', async () => {
    const storage = memoryStorage()
    const { runner } = fakeRunner([])
    const app = appFor({ runner, cronSecret: secret, deleteCached: async () => {}, storage, imageCache: memoryImageCache(storage) })
    const run = await app.request('/api/jobs/run', { headers: { Authorization: `Bearer ${secret}` } })
    expect(await run.json()).toMatchObject({ done: 0, eventsCopied: 0 })
    // The run listed nothing for jobs, since none waited; storage was reached only for the record.
    expect(storage.calls).toEqual([])
  })

  it('hands Cloudflare\'s cache to the schedule route, whose file jobs clear it', async () => {
    const key = 'd'.repeat(32)
    const storage = memoryStorage()
    storage.seed('web', `w1/${key}/640.webp`)
    const imageCache = memoryImageCache(storage)
    const { runner, calls } = fakeRunner([], undefined, { fileJobs: [{ job_id: '9', kind: 'hide_files', payload: { keys: [key] } }] })
    const app = appFor({ runner, cronSecret: secret, deleteCached: async () => {}, storage, imageCache })
    const run = await app.request('/api/jobs/run', { headers: { Authorization: `Bearer ${secret}` } })
    expect(await run.json()).toMatchObject({ done: 1, failed: 0 })
    expect(calls.finished).toEqual(['9'])
    expect(imageCache.cleared).toEqual([{ keys: [key], stillPublic: [] }])
  })
})

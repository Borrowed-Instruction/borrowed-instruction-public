// The outbox runner's work, each minute (GET /api/jobs/run): claim the waiting jobs it can do,
// taking things out of view first, do each, and mark it finished or failed; then the clean-ups.
// Everything runs as outbox_runner, which may only call the runner's functions. Where Cloudflare R2
// is set up, it also does the file jobs (./files.ts), which clear Cloudflare's cache at the image
// address too, and copies the record of changes out (./record.ts); elsewhere those wait.
import { z } from 'zod'
import { sql } from '../db/database.js'
import type { QueueHealth, ScheduleDatabase } from '../routes/define-route.js'
import { stoppable, stoppableCache, type ImageCache, type Storage } from '../storage/storage.js'
import { fileJobKinds, runFileJob, type FileJobKind } from './files.js'
import { copyRecord } from './record.js'

/** The kinds of job the runner does everywhere, and the file jobs it does where storage is set up. */
export const cacheKinds: readonly string[] = ['delete_cached']
export const fileKinds: readonly string[] = fileJobKinds

/**
 * Cache deletions claimed at a time; how long one run may keep working (it stops before the next job
 * once it's spent); the most tags deleted in one call; the longest one deletion may take; and the
 * longest one file job may take. File jobs are claimed one at a time, so none waits claimed.
 */
export const runLimits = { batch: 50, budgetMs: 20_000, tagsPerDeletion: 64, deletionTimeoutMs: 10_000, fileJobTimeoutMs: 25_000 } as const

const cacheTag = /^[A-Za-z0-9:%_.-]{1,200}$/

const jobId = z.string().regex(/^\d+$/)

const cacheJob = z.object({
  job_id: jobId,
  kind: z.literal('delete_cached'),
  // No upper bound: a picture can carry many labels, and its takedown must still go through. The tags
  // are deleted in batches.
  payload: z.object({ tags: z.array(z.string().regex(cacheTag)).min(1) }),
})

const fileJob = z.object({ job_id: jobId, kind: z.enum(fileJobKinds), payload: z.unknown() })

export type RunSummary = {
  done: number
  failed: number
  readingsErased: number
  drawsDeleted: number
  limitsPruned: number
  /** Pictures their uploader deleted while something kept them, erased now that nothing does. */
  picturesErased: number
  /** Changes copied to the record bucket; 0 where storage isn't set up. */
  eventsCopied: number
}

type RunOptions = {
  readonly now?: () => number
  readonly budgetMs?: number
  readonly deletionTimeoutMs?: number
  readonly fileJobTimeoutMs?: number
  /** Cloudflare R2, where it's set up. Without it, file jobs wait in the queue. */
  readonly storage?: Storage | null
  /**
   * Cloudflare's cache at the image address, set up with R2. File jobs need both: a takedown isn't
   * done until Cloudflare's copies are gone, so without it they wait, and /api/health alerts.
   */
  readonly imageCache?: ImageCache | null
}

class TookTooLong extends Error {}

// Gives up on work that takes too long, so one stuck call can't hold the whole run. `onLate` runs
// first, to stop what's still going.
async function withTimeout<T>(work: Promise<T>, ms: number, what: string, onLate?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onLate?.()
      reject(new TookTooLong(`${what} took over ${ms / 1000} seconds.`))
    }, ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

type ClaimedJob = { job_id: string; kind: string; payload: unknown }

export async function runOutbox(
  db: ScheduleDatabase,
  deleteCached: (tags: readonly string[]) => Promise<void>,
  options: RunOptions = {},
): Promise<RunSummary> {
  const now = options.now ?? Date.now
  const started = now()
  const budget = options.budgetMs ?? runLimits.budgetMs
  const timeout = options.deletionTimeoutMs ?? runLimits.deletionTimeoutMs
  const fileTimeout = options.fileJobTimeoutMs ?? runLimits.fileJobTimeoutMs
  const storage = options.storage ?? null
  const imageCache = options.imageCache ?? null
  const timeLeft = () => now() - started < budget
  // Where there are files to move too, each kind of work gets its share of the run, so slow cache
  // deletions can't keep a takedown's files in public view, nor file jobs keep the record waiting.
  const within = (share: number) => () => now() - started < budget * share
  let done = 0
  let failed = 0

  // Claims jobs of the given kinds, a batch at a time, and does each. `work` answers false for a job
  // the database stopped, which is neither finished nor failed here.
  const drain = async (
    kinds: readonly string[],
    batch: number,
    timeLeft: () => boolean,
    work: (job: ClaimedJob) => Promise<boolean>,
    keepLeaseWhenLate = false,
  ) => {
    while (timeLeft()) {
      const jobs = await db.asRunner((tx) =>
        tx.query<ClaimedJob>(sql`select job_id, kind, payload from private.claim_jobs(${kinds}::text[], ${batch})`),
      )
      for (const job of jobs) {
        // Out of time: the rest of this batch is claimed again once its lease runs out.
        if (!timeLeft()) return
        try {
          if (await work(job)) {
            await db.asRunner((tx) => tx.query(sql`select private.finish_job(${job.job_id})`))
            done += 1
          }
        } catch (error) {
          failed += 1
          // A file job that took too long may still have a call to R2 on its way. Its lease is left
          // to run out, so no other job for the same picture starts until then.
          if (keepLeaseWhenLate && error instanceof TookTooLong) {
            console.error(`[runner] job ${job.job_id}: ${error.message}`)
            continue
          }
          const reason = error instanceof Error ? error.message : 'It failed, with no message.'
          try {
            await db.asRunner((tx) => tx.query(sql`select private.fail_job(${job.job_id}, ${reason.slice(0, 500)})`))
          } catch (failError) {
            // The lease runs out on its own, and the job is claimed again.
            console.error(`[runner] job ${job.job_id} failed, and couldn't be marked failed:`, failError)
          }
        }
      }
      if (jobs.length < batch) return
    }
  }

  // Cached answers first: they're quick, and they're what visitors still see.
  await drain(cacheKinds, runLimits.batch, storage === null ? timeLeft : within(0.4), async (job) => {
    const { payload } = cacheJob.parse(job)
    const tags = [...new Set(payload.tags)]
    for (let i = 0; i < tags.length; i += runLimits.tagsPerDeletion) {
      await withTimeout(deleteCached(tags.slice(i, i + runLimits.tagsPerDeletion)), timeout, 'Deleting cached answers')
    }
    return true
  })

  let eventsCopied = 0
  if (storage !== null && imageCache !== null) {
    // Cloudflare clears its cache at most 5 times a minute for the whole account (after a burst of
    // 25), so a run clears once, for every file its jobs moved (100 folders a call), and only then
    // finishes those jobs. If Cloudflare refuses, they fail together and are tried again.
    const toClear = new Set<string>()
    const clearedThenFinished: string[] = []
    const collect: ImageCache = {
      clear: async (keys) => {
        for (const key of keys) toClear.add(key)
      },
    }
    await drain(
      fileKinds,
      1,
      within(0.8),
      async (job) => {
        const { job_id: id, kind, payload } = fileJob.parse(job)
        const mayDelete = async () => {
          const [row] = await db.asRunner((tx) =>
            tx.query<{ go: boolean }>(sql`select private.start_deleting_files(${id}) as go`),
          )
          return row?.go === true
        }
        // Once given up on, the job can't start another call to R2, or add to what's cleared.
        let stopped = false
        const guarded = stoppable(storage, () => stopped)
        const cache = stoppableCache(collect, () => stopped)
        const finished = await withTimeout(
          runFileJob(guarded, kind as FileJobKind, payload, async () => !stopped && (await mayDelete()), cache),
          fileTimeout,
          'Moving the files',
          () => {
            stopped = true
          },
        )
        if (finished) clearedThenFinished.push(id)
        // Not finished yet: below, once Cloudflare's copies are cleared.
        return false
      },
      true,
    )
    let clearFailure: string | null = null
    if (toClear.size > 0) {
      try {
        await imageCache.clear([...toClear])
      } catch (error) {
        clearFailure = error instanceof Error ? error.message : 'Clearing Cloudflare\'s cache failed, with no message.'
      }
    }
    for (const id of clearedThenFinished) {
      try {
        if (clearFailure === null) {
          await db.asRunner((tx) => tx.query(sql`select private.finish_job(${id})`))
          done += 1
        } else {
          failed += 1
          await db.asRunner((tx) => tx.query(sql`select private.fail_job(${id}, ${clearFailure.slice(0, 500)})`))
        }
      } catch (error) {
        // The lease runs out on its own, and the job is claimed again.
        console.error(`[runner] job ${id} couldn't be marked finished or failed:`, error)
      }
    }
  }
  if (storage !== null) {
    try {
      eventsCopied = await copyRecord(db, storage, timeLeft)
    } catch (error) {
      // Tried again next minute; /api/health alerts if the record falls 10 minutes behind.
      console.error('[runner] copying the record of changes failed:', error)
    }
  }

  const [cleaned] = await db.asRunner((tx) =>
    tx.query<{ readings_erased: number; draws_deleted: number; limits_pruned: number; pictures_erased: number }>(
      sql`select readings_erased, draws_deleted, limits_pruned, pictures_erased from private.run_cleanups()`,
    ),
  )
  return {
    done,
    failed,
    readingsErased: cleaned?.readings_erased ?? 0,
    drawsDeleted: cleaned?.draws_deleted ?? 0,
    limitsPruned: cleaned?.limits_pruned ?? 0,
    picturesErased: cleaned?.pictures_erased ?? 0,
    eventsCopied,
  }
}

/**
 * How long the oldest job has waited past its time, and how many have failed for good. Where
 * storage is set up, the file jobs count too, and so does the record of changes waiting to be
 * copied out.
 */
export async function readQueueHealth(db: ScheduleDatabase, withStorage = false): Promise<QueueHealth> {
  const kinds = withStorage ? [...cacheKinds, ...fileKinds] : cacheKinds
  return db.asRunner(async (tx) => {
    const [row] = await tx.query<{ oldest_waiting_minutes: number; failed_jobs: number }>(
      sql`select oldest_waiting_minutes, failed_jobs from private.queue_health(${kinds}::text[])`,
    )
    const [record] = withStorage
      ? await tx.query<{ minutes: number }>(sql`select private.events_waiting_minutes() as minutes`)
      : []
    return {
      oldestWaitingMinutes: row?.oldest_waiting_minutes ?? 0,
      failedJobs: row?.failed_jobs ?? 0,
      oldestEventMinutes: record?.minutes ?? 0,
    }
  })
}

/** Degraded when a job or a change to copy out has waited 10 minutes or more, or a job has failed for good. */
export function queueIsHealthy(queue: QueueHealth): boolean {
  return queue.oldestWaitingMinutes < 10 && queue.failedJobs === 0 && queue.oldestEventMinutes < 10
}

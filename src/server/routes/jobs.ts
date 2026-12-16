import { runOutbox } from '../jobs/outbox.js'
import { defineRoute } from './define-route.js'

/**
 * The outbox runner, which Vercel Cron calls every minute with its secret (decided 2026-11-09).
 * The one GET that changes things, because Vercel Cron only sends GET; the schedule caller opens it
 * to the secret alone. Answers only counts.
 */
export const runJobs = defineRoute({
  method: 'GET',
  path: '/api/jobs/run',
  caller: 'schedule',
  handler: ({ db, deleteCached, storage, imageCache }) => runOutbox(db, deleteCached, { storage, imageCache }),
})

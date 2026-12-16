import { ApiError } from '../errors.js'
import { queueIsHealthy } from '../jobs/outbox.js'
import { defineRoute } from './define-route.js'

/**
 * For the uptime checker: ok while the API runs and, where the runner is set up, the outbox keeps
 * up. Degraded (503) when a job has waited 10 minutes or more, or one has failed for good, so the
 * checker alerts. It says nothing more.
 */
export const health = defineRoute({
  method: 'GET',
  path: '/api/health',
  caller: 'visitor',
  checksQueue: true,
  handler: async ({ queueHealth }) => {
    const queue = await queueHealth()
    if (queue !== null && !queueIsHealthy(queue)) {
      throw new ApiError(503, 'Degraded: the job queue needs attention.')
    }
    return { status: 'ok' }
  },
})

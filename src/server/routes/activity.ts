// Activity (pull request 22): what changed in the library, newest first, with who did each, and
// marking it seen. For someone signed in, run as them (db.asUser), never cached. The count on ≡ comes
// with GET /api/me.
import {
  activityInput,
  activityPanelSize,
  activitySeenInput,
  type ActivityAnswer,
  type ActivitySeenAnswer,
} from '../../shared/activity.js'
import { activityRows, markActivitySeen } from '../data/activity.js'
import { defineRoute } from './define-route.js'
import { inWords } from './contributing.js'

/** The newest rows (20 for the panel, 50 a page for the history page), or those before a place. */
export const activityRoute = defineRoute({
  method: 'GET',
  path: '/api/activity',
  caller: 'curator',
  input: activityInput,
  handler: async ({ input, db, imageHost }): Promise<ActivityAnswer> => {
    const { items, next } = await db.asUser((tx) => activityRows(tx, input.before, input.limit ?? activityPanelSize))
    return { imageHost, items, next }
  },
})

/** Everything up to the newest row shown has been seen: the count on ≡ starts again from there. */
export const activitySeenRoute = defineRoute({
  method: 'POST',
  path: '/api/activity/seen',
  caller: 'curator',
  input: activitySeenInput,
  handler: async ({ input, db }): Promise<ActivitySeenAnswer> => {
    await inWords('That\'s enough for now.', () => db.asUser((tx) => markActivitySeen(tx, input.until)))
    return { seen: true }
  },
})

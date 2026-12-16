// Deleting cached answers from Vercel's CDN, by tag. Delete, not invalidate: invalidating serves the
// old copy once more while it refreshes, which a takedown can't allow (security doc, leak 15). It
// works only inside a Vercel Function; the outbox runner is the only caller.
import { dangerouslyDeleteByTag } from '@vercel/functions'

// Where Vercel's runtime offers the purge API to the request (as @vercel/functions reads it).
const requestContext = Symbol.for('@vercel/request-context')

type ContextStore = { get?: () => { purge?: unknown } | undefined }

/** Whether this request can delete cached answers. */
export function purgeAvailable(): boolean {
  const store = (globalThis as unknown as Record<symbol, ContextStore | undefined>)[requestContext]
  return store?.get?.()?.purge != null
}

export async function deleteCachedByTag(tags: readonly string[]): Promise<void> {
  // dangerouslyDeleteByTag does nothing, without a word, where the purge API is missing. A job marked
  // done then would leave a hidden picture's cached pages up, so it fails instead, and alerts.
  if (!purgeAvailable()) {
    throw new Error('Vercel\'s purge API isn\'t available here, so nothing was deleted.')
  }
  await dangerouslyDeleteByTag([...tags])
}

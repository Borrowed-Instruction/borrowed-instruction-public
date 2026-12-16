// Clearing Cloudflare's copies of pictures' web sizes. The web bucket is served at the image address
// (IMAGE_HOST) through Cloudflare's cache, which keeps each file for up to a year. So once a file
// job has taken a picture's web sizes out of the bucket, or put them back, the runner clears that
// file's folder from the cache, or the old copy (or a cached "not found") would go on being served.
//
// By prefix, not by address: a prefix clears every width, every copy asked for with a query string
// (?x=1 is a copy of its own in the cache), and any width made in the future. It can't reach a copy
// kept under a disguised address (/w%31/… is /w1/… to R2, but a copy of its own to Cloudflare), so
// Cloudflare refuses any image address with %, /. or \ in it (supabase/README.md, step 11.3). One fixed address, the
// zone's own (from settings, checked), the folders checked by imageFolder, a time limit, a cap on
// what's read, and no redirects. The token can only clear this zone's cache, and is never logged.
// Cloudflare's docs, read 2026-11-24: https://developers.cloudflare.com/cache/how-to/purge-cache/
import { z } from 'zod'
import { imageFolder } from '../../shared/images.js'
import type { ImageSettings } from '../settings.js'
import { webVersions, type ImageCache } from './storage.js'

/** How long one call may take, in milliseconds: well inside a file job's 25 seconds. */
export const clearTimeoutMs = 8_000

/** The most folders Cloudflare takes in one call. */
export const foldersPerCall = 100

/** The most of an answer that's read. */
const maxAnswerBytes = 64 * 1024

const answer = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number().int() }).loose()).max(50).optional(),
}).loose()

type Fetch = (request: Request) => Promise<Response>

export function createImageCache(settings: ImageSettings, send: Fetch = (request) => fetch(request)): ImageCache {
  const endpoint = `https://api.cloudflare.com/client/v4/zones/${settings.zoneId}/purge_cache`
  const clearFolders = async (prefixes: readonly string[]): Promise<void> => {
    let response: Response
    try {
      response = await send(
        new Request(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${settings.purgeToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefixes }),
          redirect: 'error',
          signal: AbortSignal.timeout(clearTimeoutMs),
        }),
      )
    } catch {
      // The reason may carry the request; it's never passed on.
      throw new Error('Cloudflare couldn\'t be reached to clear its cache.')
    }
    let text: string | null
    try {
      text = await readCapped(response)
    } catch {
      // Cut off part-way, such as by the time limit.
      throw new Error('Cloudflare couldn\'t be reached to clear its cache.')
    }
    let parsed: z.output<typeof answer> | null = null
    try {
      const checked = answer.safeParse(text === null ? null : JSON.parse(text))
      parsed = checked.success ? checked.data : null
    } catch {
      parsed = null
    }
    // Only a 200 that says success: Cloudflare has taken the request, and clears every data centre.
    if (response.status === 200 && parsed?.success === true) return
    const codes = (parsed?.errors ?? []).map((error) => error.code).slice(0, 5)
    throw new Error(
      `Cloudflare didn't clear its cache (HTTP ${response.status}${codes.length > 0 ? `, code ${codes.join(', ')}` : ''}).`,
    )
  }
  return {
    async clear(keys) {
      const folders = [...new Set(keys)].flatMap((key) => webVersions.map((version) => imageFolder(settings.host, key, version)))
      for (let i = 0; i < folders.length; i += foldersPerCall) {
        await clearFolders(folders.slice(i, i + foldersPerCall))
      }
    },
  }
}

async function readCapped(response: Response): Promise<string | null> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxAnswerBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

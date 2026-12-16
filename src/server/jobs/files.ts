// The outbox's file jobs: what happens to a picture's files in Cloudflare R2 when its status
// changes. Each is safe to run twice, and to run again after stopping half-way: nothing is deleted
// from where it was until it's been seen where it's going. Whenever the web bucket changes, the
// job then asks for Cloudflare's cached copies at the image address to be cleared, every time it
// runs, so a job tried again after a failed clearing asks again. The runner clears once a run, for
// all of its jobs, and finishes a job only after that (outbox.ts).
import { z } from 'zod'
import {
  evidenceOriginalPlace,
  evidenceTmpPlace,
  evidenceWebPlace,
  hiddenPlace,
  originalPlace,
  tmpPlace,
  webPlace,
  webVersions,
  type ImageCache,
  type Place,
  type Storage,
} from '../storage/storage.js'

export const fileJobKinds = ['hide_files', 'show_files', 'delete_files', 'quarantine_files'] as const
export type FileJobKind = (typeof fileJobKinds)[number]

const payloadSchema = z.object({
  // Every file ever written for the picture, as the database listed them when the job was queued.
  keys: z.array(z.string().regex(/^[0-9a-f]{32}$/)).max(1000),
  // The status the picture left, for a change of status.
  from: z.string().max(40).optional(),
})

// Copies everything in one place to another, under the same names, skipping what's already there
// (the evidence bucket refuses overwriting). Then, unless the source is kept, deletes it from the
// first place, but only once a fresh listing shows every object arrived.
async function carry(storage: Storage, from: Place, to: Place, keepSource = false): Promise<void> {
  const names = (await storage.list(from.bucket, from.prefix)).map((key) => key.slice(from.prefix.length))
  if (names.length === 0) return
  const there = new Set(await storage.list(to.bucket, to.prefix))
  for (const name of names) {
    if (!there.has(to.prefix + name)) {
      await storage.copy({ bucket: from.bucket, key: from.prefix + name }, { bucket: to.bucket, key: to.prefix + name })
    }
  }
  if (keepSource) return
  const arrived = new Set(await storage.list(to.bucket, to.prefix))
  const missing = names.filter((name) => !arrived.has(to.prefix + name))
  if (missing.length > 0) {
    throw new Error(`${missing.length} file(s) didn't arrive, so nothing was deleted.`)
  }
  await storage.remove(from.bucket, names.map((name) => from.prefix + name))
}

async function empty(storage: Storage, place: Place): Promise<void> {
  const keys = await storage.list(place.bucket, place.prefix)
  if (keys.length > 0) await storage.remove(place.bucket, keys)
}

/**
 * Does one file job. `mayDelete` is the database's last look before a deletion: false when the
 * picture is held or quarantined by now, or the job is no longer this runner's. Answers false when
 * the job was stopped that way, and so mustn't be marked finished. `cache` is Cloudflare's copies
 * at the image address, cleared once the web bucket has changed.
 */
export async function runFileJob(
  storage: Storage,
  kind: FileJobKind,
  payload: unknown,
  mayDelete: () => Promise<boolean>,
  cache: ImageCache,
): Promise<boolean> {
  const { keys, from } = payloadSchema.parse(payload)
  switch (kind) {
    case 'hide_files':
      // The web sizes leave public view; the original was never in it.
      for (const key of keys) {
        for (const v of webVersions) await carry(storage, webPlace(key, v), hiddenPlace(key, v))
      }
      // Only once they've left the bucket: a copy cached before that is cleared, and one asked for
      // after it finds nothing there.
      await cache.clear(keys)
      break
    case 'show_files':
      for (const key of keys) {
        // Back from where hiding put them.
        for (const v of webVersions) await carry(storage, hiddenPlace(key, v), webPlace(key, v))
        // A picture restored from quarantine gets its files back from the evidence bucket, whose
        // copies stay. Only then: nothing else ever reads that bucket.
        if (from === 'quarantined') {
          for (const v of webVersions) await carry(storage, evidenceWebPlace(key, v), webPlace(key, v), true)
          await carry(storage, evidenceOriginalPlace(key), originalPlace(key), true)
        }
      }
      // Cloudflare keeps a "not found" for a few minutes too: cleared, so the picture shows at once.
      await cache.clear(keys)
      break
    case 'quarantine_files':
      // Everything goes to the evidence bucket, wherever it was: for a blocked upload, the file as
      // the browser sent it. Nothing is ever deleted there.
      for (const key of keys) {
        await carry(storage, tmpPlace(key), evidenceTmpPlace(key))
        await carry(storage, originalPlace(key), evidenceOriginalPlace(key))
        for (const v of webVersions) {
          await carry(storage, webPlace(key, v), evidenceWebPlace(key, v))
          await carry(storage, hiddenPlace(key, v), evidenceWebPlace(key, v))
        }
      }
      await cache.clear(keys)
      break
    case 'delete_files': {
      // Asked before each place is emptied, so a hold or quarantine set meanwhile stops the rest.
      // The public web sizes first, then Cloudflare's copies of them, then the private places, the
      // original last. An upload that ended leaves only its unprocessed file, or what was made before
      // it ended. Never the evidence bucket.
      let stopped = false
      webSizes: for (const key of keys) {
        for (const v of webVersions) {
          if (!(await mayDelete())) {
            stopped = true
            break webSizes
          }
          await empty(storage, webPlace(key, v))
        }
      }
      // Cleared even when the database stopped the rest: clearing a cache never touches a file, and
      // whatever left the public bucket must leave Cloudflare's cache too.
      await cache.clear(keys)
      if (stopped) return false
      for (const key of keys) {
        for (const place of [...webVersions.map((v) => hiddenPlace(key, v)), tmpPlace(key), originalPlace(key)]) {
          if (!(await mayDelete())) return false
          await empty(storage, place)
        }
      }
      break
    }
  }
  return true
}

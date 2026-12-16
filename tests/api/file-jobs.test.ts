// The outbox's file jobs, against a stand-in for Cloudflare R2: what hiding, showing, removing and
// quarantining a picture do to its files, and that each can stop half-way and run again.
import { describe, expect, it } from 'vitest'
import { runFileJob as runWithCache, type FileJobKind } from '../../src/server/jobs/files.js'
import { eventKey, originalPlace, stoppable, stoppableCache, webPlace, type Storage } from '../../src/server/storage/storage.js'
import { memoryImageCache, memoryStorage, type MemoryImageCache, type MemoryStorage } from '../memory-storage.js'

// Each storage gets its own stand-in for Cloudflare's cache, so a test can see what was cleared, and when.
const caches = new WeakMap<Storage, MemoryImageCache>()
function cacheOf(storage: MemoryStorage): MemoryImageCache {
  const cache = caches.get(storage) ?? memoryImageCache(storage)
  caches.set(storage, cache)
  return cache
}
const runFileJob = (storage: MemoryStorage, kind: FileJobKind, payload: unknown, mayDelete: () => Promise<boolean>) =>
  runWithCache(storage, kind, payload, mayDelete, cacheOf(storage))

const key = 'a'.repeat(32)
const other = 'b'.repeat(32)
const yes = async () => true

// A picture as the upload work will leave it: the original, private, and two web sizes, public.
function withPicture(fileKey = key) {
  const storage = memoryStorage()
  storage.seed('originals', `f/${fileKey}/original.jpg`)
  storage.seed('web', `w1/${fileKey}/640.webp`)
  storage.seed('web', `w1/${fileKey}/1280.webp`)
  return storage
}

const live = [`originals:f/${key}/original.jpg`, `web:w1/${key}/1280.webp`, `web:w1/${key}/640.webp`]
const hidden = [`originals:f/${key}/original.jpg`, `originals:hidden/w1/${key}/1280.webp`, `originals:hidden/w1/${key}/640.webp`]
const evidence = [`evidence:f/${key}/original.jpg`, `evidence:w1/${key}/1280.webp`, `evidence:w1/${key}/640.webp`]

describe('hiding a picture', () => {
  it('moves its web sizes out of the public bucket, and showing it moves them back', async () => {
    const storage = withPicture()
    expect(await runFileJob(storage, 'hide_files', { image_id: 1, keys: [key] }, yes)).toBe(true)
    expect(storage.all()).toEqual(hidden)
    await runFileJob(storage, 'show_files', { image_id: 1, keys: [key] }, yes)
    expect(storage.all()).toEqual(live)
  })

  it('leaves other pictures\' files alone', async () => {
    const storage = withPicture()
    storage.seed('web', `w1/${other}/640.webp`)
    await runFileJob(storage, 'hide_files', { keys: [key] }, yes)
    expect(storage.all()).toContain(`web:w1/${other}/640.webp`)
  })

  it('deletes nothing from public view\'s source until every copy is seen to have arrived', async () => {
    const storage = withPicture()
    storage.failNext('copy')
    await expect(runFileJob(storage, 'hide_files', { keys: [key] }, yes)).rejects.toThrow('R2 said no to copy.')
    // Nothing was deleted; the files are still where they were.
    expect(storage.all()).toEqual(live)
    // Run again: it finishes.
    await runFileJob(storage, 'hide_files', { keys: [key] }, yes)
    expect(storage.all()).toEqual(hidden)
  })

  it('can run twice, and again after stopping between the copy and the delete', async () => {
    const storage = withPicture()
    storage.failNext('remove')
    await expect(runFileJob(storage, 'hide_files', { keys: [key] }, yes)).rejects.toThrow()
    await runFileJob(storage, 'hide_files', { keys: [key] }, yes)
    await runFileJob(storage, 'hide_files', { keys: [key] }, yes)
    expect(storage.all()).toEqual(hidden)
  })
})

describe('removing a picture', () => {
  it('deletes its original and every web size, hidden ones included, asking the database first', async () => {
    const storage = withPicture()
    await runFileJob(storage, 'hide_files', { keys: [key] }, yes)
    storage.seed('web', `w1/${other}/640.webp`)
    let asked = 0
    const done = await runFileJob(storage, 'delete_files', { keys: [key] }, async () => {
      asked += 1
      return true
    })
    expect(done).toBe(true)
    // Before each place is emptied: the web sizes, the hidden ones, the unprocessed upload, the original.
    expect(asked).toBe(4)
    expect(storage.all()).toEqual([`web:w1/${other}/640.webp`])
  })

  it('deletes nothing when the database says the picture is held or quarantined by now', async () => {
    const storage = withPicture()
    expect(await runFileJob(storage, 'delete_files', { keys: [key] }, async () => false)).toBe(false)
    expect(storage.all()).toEqual(live)
    expect(storage.calls.filter((call) => call.startsWith('remove'))).toEqual([])
  })

  it('stops part-way when the picture is held or quarantined meanwhile, keeping the original', async () => {
    const storage = withPicture()
    let asked = 0
    expect(await runFileJob(storage, 'delete_files', { keys: [key] }, async () => (asked += 1) < 4)).toBe(false)
    expect(storage.all()).toEqual([`originals:f/${key}/original.jpg`])
  })

  it('never touches the evidence bucket', async () => {
    const storage = withPicture()
    await runFileJob(storage, 'quarantine_files', { keys: [key] }, yes)
    await runFileJob(storage, 'delete_files', { keys: [key] }, yes)
    expect(storage.all()).toEqual(evidence)
  })
})

describe('quarantining a picture', () => {
  it('moves everything to the evidence bucket, from public view and from hiding', async () => {
    const storage = withPicture()
    await runFileJob(storage, 'quarantine_files', { keys: [key] }, yes)
    expect(storage.all()).toEqual(evidence)

    const wasHidden = withPicture()
    await runFileJob(wasHidden, 'hide_files', { keys: [key] }, yes)
    await runFileJob(wasHidden, 'quarantine_files', { keys: [key] }, yes)
    expect(wasHidden.all()).toEqual(evidence)
  })

  it('can run again after stopping half-way, though the evidence bucket refuses overwriting', async () => {
    const storage = withPicture()
    storage.failNext('remove')
    await expect(runFileJob(storage, 'quarantine_files', { keys: [key] }, yes)).rejects.toThrow()
    await runFileJob(storage, 'quarantine_files', { keys: [key] }, yes)
    expect(storage.all()).toEqual(evidence)
  })

  it('gives a restored picture its files back, and keeps the evidence copies', async () => {
    const storage = withPicture()
    await runFileJob(storage, 'quarantine_files', { keys: [key] }, yes)
    await runFileJob(storage, 'show_files', { keys: [key], from: 'quarantined', to: 'live' }, yes)
    expect(storage.all()).toEqual([...evidence, ...live].sort())
    // Quarantined a second time: the copies already there stay, and the rest leave again.
    await runFileJob(storage, 'quarantine_files', { keys: [key] }, yes)
    expect(storage.all()).toEqual(evidence)
  })
})

describe('an upload that ended before it went live', () => {
  it('has its unprocessed file deleted, with anything already made from it', async () => {
    const storage = memoryStorage()
    storage.seed('originals', `tmp/${key}/upload`)
    storage.seed('originals', `f/${key}/original.jpg`)
    storage.seed('web', `w1/${key}/640.webp`)
    storage.seed('originals', `tmp/${other}/upload`)
    expect(await runFileJob(storage, 'delete_files', { image_id: 7, keys: [key] }, yes)).toBe(true)
    expect(storage.all()).toEqual([`originals:tmp/${other}/upload`])
  })

  it('keeps a blocked upload\'s file in the evidence bucket, where the public bucket never saw it', async () => {
    const storage = memoryStorage()
    storage.seed('originals', `tmp/${key}/upload`)
    await runFileJob(storage, 'quarantine_files', { image_id: 7, keys: [key] }, yes)
    expect(storage.all()).toEqual([`evidence:tmp/${key}/upload`])
    expect(storage.calls.filter((call) => call.includes('web:') && !call.startsWith('list'))).toEqual([])
  })
})

describe('showing a picture that wasn\'t quarantined', () => {
  it('never reads the evidence bucket, even if copies from an earlier quarantine are there', async () => {
    const storage = memoryStorage()
    storage.seed('evidence', `w1/${key}/640.webp`)
    storage.seed('evidence', `f/${key}/original.jpg`)
    await runFileJob(storage, 'show_files', { keys: [key], from: 'hidden', to: 'live' }, yes)
    expect(storage.all()).toEqual([`evidence:f/${key}/original.jpg`, `evidence:w1/${key}/640.webp`])
    expect(storage.calls.filter((call) => call.includes('evidence'))).toEqual([])
  })
})

describe('a file job\'s payload', () => {
  it.each([['../../etc'], ['A'.repeat(32)], [`${key}/`], ['']])('refuses the key %j, touching nothing', async (bad) => {
    const storage = withPicture()
    await expect(runFileJob(storage, 'delete_files', { keys: [bad] }, yes)).rejects.toThrow()
    expect(storage.calls).toEqual([])
  })

  it('does every file a picture ever had', async () => {
    const storage = withPicture()
    storage.seed('web', `w1/${other}/640.webp`)
    await runFileJob(storage, 'hide_files', { keys: [key, other] }, yes)
    expect(storage.all().filter((name) => name.startsWith('web:'))).toEqual([])
  })
})

describe('Cloudflare\'s cached copies, at the image address', () => {
  it('are cleared once a hidden picture\'s web sizes have left the public bucket, never before', async () => {
    const storage = withPicture()
    await runFileJob(storage, 'hide_files', { keys: [key] }, yes)
    expect(cacheOf(storage).cleared).toEqual([{ keys: [key], stillPublic: [] }])
  })

  it('are cleared when a picture is removed or quarantined, after its web sizes are gone', async () => {
    const removed = withPicture()
    await runFileJob(removed, 'delete_files', { keys: [key] }, yes)
    expect(cacheOf(removed).cleared).toEqual([{ keys: [key], stillPublic: [] }])

    const quarantined = withPicture()
    await runFileJob(quarantined, 'quarantine_files', { keys: [key] }, yes)
    expect(cacheOf(quarantined).cleared).toEqual([{ keys: [key], stillPublic: [] }])
  })

  it('are cleared when a picture comes back, so a cached "not found" doesn\'t hide it', async () => {
    const storage = withPicture()
    await runFileJob(storage, 'hide_files', { keys: [key] }, yes)
    await runFileJob(storage, 'show_files', { keys: [key], from: 'hidden', to: 'live' }, yes)
    expect(cacheOf(storage).cleared[1]).toEqual({ keys: [key], stillPublic: [`web:w1/${key}/1280.webp`, `web:w1/${key}/640.webp`] })
  })

  it('are cleared for every file the picture ever had, in one go', async () => {
    const storage = withPicture()
    storage.seed('web', `w1/${other}/640.webp`)
    await runFileJob(storage, 'hide_files', { keys: [key, other] }, yes)
    expect(cacheOf(storage).cleared).toEqual([{ keys: [key, other], stillPublic: [] }])
  })

  it('are still cleared when the database stops a removal part-way, though nothing private is deleted', async () => {
    // The web sizes went; then the picture was held. Clearing a cache never touches a file.
    const storage = withPicture()
    let asked = 0
    expect(await runFileJob(storage, 'delete_files', { keys: [key] }, async () => (asked += 1) < 2)).toBe(false)
    expect(storage.all()).toEqual([`originals:f/${key}/original.jpg`])
    expect(cacheOf(storage).cleared).toEqual([{ keys: [key], stillPublic: [] }])
  })

  it('make the job fail when Cloudflare refuses, and running it again clears them, with nothing left to move', async () => {
    const storage = withPicture()
    cacheOf(storage).failNext()
    await expect(runFileJob(storage, 'hide_files', { keys: [key] }, yes)).rejects.toThrow('Cloudflare didn\'t clear its cache')
    // The files had already left; the job is tried again, and clears the cache then.
    expect(storage.all()).toEqual(hidden)
    expect(cacheOf(storage).cleared).toEqual([])
    expect(await runFileJob(storage, 'hide_files', { keys: [key] }, yes)).toBe(true)
    expect(cacheOf(storage).cleared).toEqual([{ keys: [key], stillPublic: [] }])
  })

  it('aren\'t touched for a payload that\'s wrong', async () => {
    const storage = withPicture()
    await expect(runFileJob(storage, 'hide_files', { keys: ['../x'] }, yes)).rejects.toThrow()
    expect(cacheOf(storage).cleared).toEqual([])
  })

  it('can\'t be cleared once the work was given up on', async () => {
    const cache = memoryImageCache()
    let stopped = false
    const guarded = stoppableCache(cache, () => stopped)
    await guarded.clear([key])
    stopped = true
    await expect(guarded.clear([key])).rejects.toThrow('This work was stopped.')
    expect(cache.cleared).toHaveLength(1)
  })
})

describe('where files live', () => {
  it('builds places only from real file keys, and event names that sort in order', () => {
    expect(webPlace(key, 1)).toEqual({ bucket: 'web', prefix: `w1/${key}/` })
    expect(() => originalPlace('../x')).toThrow()
    expect(eventKey('7')).toBe('events/000000000000000007.json')
    expect(eventKey('12') > eventKey('7')).toBe(true)
    expect(() => eventKey('1; drop')).toThrow()
  })
})

describe('work that was given up on', () => {
  it('can\'t start another call to storage', async () => {
    const inner = memoryStorage()
    inner.seed('web', `w1/${key}/640.webp`)
    let stopped = false
    const storage = stoppable(inner, () => stopped)
    expect(await storage.list('web', `w1/${key}/`)).toEqual([`w1/${key}/640.webp`])
    stopped = true
    await expect(storage.remove('web', [`w1/${key}/640.webp`])).rejects.toThrow('This work was stopped.')
    await expect(storage.copy({ bucket: 'web', key: 'a' }, { bucket: 'originals', key: 'a' })).rejects.toThrow()
    await expect(storage.list('web', 'w1/')).rejects.toThrow()
    expect(inner.all()).toEqual([`web:w1/${key}/640.webp`])
  })
})

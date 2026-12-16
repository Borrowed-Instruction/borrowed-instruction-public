// A stand-in for Cloudflare R2, in memory, for tests: four buckets of named objects. Like the real
// evidence and record buckets, `locked` buckets refuse deleting and overwriting.
import type { Bucket, ImageCache, Storage } from '../src/server/storage/storage.js'

export type MemoryStorage = Storage & {
  /** Every object, as "bucket:key", sorted. */
  all(): string[]
  /** Puts a test object in place. */
  seed(bucket: Bucket, key: string, body?: string): void
  peek(bucket: Bucket, key: string): string | undefined
  /** Makes the next call of this kind fail once. */
  failNext(call: keyof Storage): void
  calls: string[]
}

export function memoryStorage(locked: readonly Bucket[] = ['evidence', 'record']): MemoryStorage {
  const objects = new Map<string, string>()
  const failing = new Set<keyof Storage>()
  const calls: string[] = []
  const at = (bucket: Bucket, key: string) => `${bucket}:${key}`
  const enter = (call: keyof Storage, detail: string) => {
    calls.push(`${call} ${detail}`)
    if (failing.delete(call)) throw new Error(`R2 said no to ${call}.`)
  }
  return {
    calls,
    all: () => [...objects.keys()].sort(),
    seed: (bucket, key, body = 'x') => void objects.set(at(bucket, key), body),
    peek: (bucket, key) => objects.get(at(bucket, key)),
    failNext: (call) => void failing.add(call),
    async list(bucket, prefix) {
      enter('list', at(bucket, prefix))
      const start = at(bucket, prefix)
      return [...objects.keys()].filter((name) => name.startsWith(start)).map((name) => name.slice(bucket.length + 1)).sort()
    },
    async copy(from, to) {
      enter('copy', `${at(from.bucket, from.key)} -> ${at(to.bucket, to.key)}`)
      const body = objects.get(at(from.bucket, from.key))
      if (body === undefined) throw new Error('Nothing to copy.')
      if (locked.includes(to.bucket) && objects.has(at(to.bucket, to.key))) throw new Error('Locked: no overwriting.')
      objects.set(at(to.bucket, to.key), body)
    },
    async remove(bucket, keys) {
      enter('remove', keys.map((key) => at(bucket, key)).join(' '))
      if (locked.includes(bucket)) throw new Error('Locked: no deleting.')
      for (const key of keys) objects.delete(at(bucket, key))
    },
    async read(bucket, key) {
      enter('read', at(bucket, key))
      return objects.get(at(bucket, key)) ?? null
    },
    async putNew(bucket, key, body) {
      enter('putNew', at(bucket, key))
      if (objects.has(at(bucket, key))) return 'exists'
      objects.set(at(bucket, key), body)
      return 'written'
    },
  }
}

export type MemoryImageCache = ImageCache & {
  /** Each clearing: the keys, and what of theirs was still in the web bucket at that moment. */
  cleared: { keys: string[]; stillPublic: string[] }[]
  /** Makes the next clearing fail once, as Cloudflare refusing it would. */
  failNext(): void
}

/**
 * A stand-in for Cloudflare's cache at the image address. Given the storage, it notes what was
 * still in the web bucket when each clearing came, so tests can check it came after the files left.
 */
export function memoryImageCache(storage?: MemoryStorage): MemoryImageCache {
  const cleared: { keys: string[]; stillPublic: string[] }[] = []
  let failing = false
  return {
    cleared,
    failNext: () => void (failing = true),
    async clear(keys) {
      if (failing) {
        failing = false
        throw new Error('Cloudflare didn\'t clear its cache (HTTP 429, code 1134).')
      }
      const stillPublic = (storage?.all() ?? []).filter((name) => keys.some((key) => name.startsWith('web:') && name.includes(`/${key}/`)))
      cleared.push({ keys: [...keys], stillPublic })
    },
  }
}

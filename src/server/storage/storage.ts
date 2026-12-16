// Where pictures' files live in Cloudflare R2, and what the API may do with them. Jobs and routes
// use this interface; only the R2 client talks to R2 itself. A file's key is a random 128-bit value
// (32 hex digits), from image_files.key.
export type Bucket = 'originals' | 'web' | 'evidence' | 'record'

export type Place = { readonly bucket: Bucket; readonly prefix: string }

export type Storage = {
  /** The key of every object under a prefix. Throws if there are more than it can list. */
  list(bucket: Bucket, prefix: string): Promise<string[]>
  /** Copies one object, within a bucket or to another. */
  copy(from: { bucket: Bucket; key: string }, to: { bucket: Bucket; key: string }): Promise<void>
  /** Deletes objects. One that's already gone isn't an error. */
  remove(bucket: Bucket, keys: readonly string[]): Promise<void>
  /** A small object's text, or null if nothing is there. */
  read(bucket: Bucket, key: string): Promise<string | null>
  /** Writes an object only if nothing is there yet: never over an existing one. */
  putNew(bucket: Bucket, key: string, body: string, contentType: string): Promise<'written' | 'exists'>
}

/**
 * Cloudflare's cached copies of the web sizes, served at the image address. Only the runner's file
 * jobs use it (storage/image-cache.ts), right after a picture's web sizes leave the web bucket or
 * come back to it.
 */
export type ImageCache = {
  /** Clears every web size of these files, every version, however they were asked for. Throws if Cloudflare didn't take it. */
  clear(keys: readonly string[]): Promise<void>
}

/** Every set of web sizes there has ever been, so hiding and removal reach the old ones too. */
export const webVersions: readonly number[] = [1]

const fileKey = /^[0-9a-f]{32}$/

function checked(key: string): string {
  if (!fileKey.test(key)) throw new Error('That isn\'t a file key.')
  return key
}

/** The original, as uploaded: private, never served. */
export const originalPlace = (key: string): Place => ({ bucket: 'originals', prefix: `f/${checked(key)}/` })

/** One set of web sizes, where visitors' browsers load them from. */
export const webPlace = (key: string, version: number): Place => ({ bucket: 'web', prefix: `w${version}/${checked(key)}/` })

/** A hidden picture's web sizes: out of public view, in the private bucket. */
export const hiddenPlace = (key: string, version: number): Place => ({
  bucket: 'originals',
  prefix: `hidden/w${version}/${checked(key)}/`,
})

/** An upload as the browser sent it, before it's processed: private, and gone within a day. */
export const tmpPlace = (key: string): Place => ({ bucket: 'originals', prefix: `tmp/${checked(key)}/` })

/** A blocked upload kept as evidence, in the evidence bucket, under the same path. */
export const evidenceTmpPlace = (key: string): Place => ({ bucket: 'evidence', prefix: `tmp/${checked(key)}/` })

/** A quarantined picture's files, in the evidence bucket, under the same paths. */
export const evidenceOriginalPlace = (key: string): Place => ({ bucket: 'evidence', prefix: `f/${checked(key)}/` })
export const evidenceWebPlace = (key: string, version: number): Place => ({
  bucket: 'evidence',
  prefix: `w${version}/${checked(key)}/`,
})

/** Where one change in the record of changes is kept, in order. */
export const eventKey = (seq: string): string => {
  if (!/^\d{1,18}$/.test(seq)) throw new Error('That isn\'t an event\'s number.')
  return `events/${seq.padStart(18, '0')}.json`
}

/** The buckets where nothing is ever deleted or overwritten. Cloudflare's bucket locks say the same. */
export const keptBuckets: readonly Bucket[] = ['evidence', 'record']

/**
 * The same storage, refusing every call once `stopped` answers true: for work that was given up on
 * (it took too long) but is still running, so it can't go on moving files behind a newer job.
 */
export function stoppable(storage: Storage, stopped: () => boolean): Storage {
  const check = () => {
    if (stopped()) throw new Error('This work was stopped.')
  }
  return {
    list: async (...args) => (check(), storage.list(...args)),
    copy: async (...args) => (check(), storage.copy(...args)),
    remove: async (...args) => (check(), storage.remove(...args)),
    read: async (...args) => (check(), storage.read(...args)),
    putNew: async (...args) => (check(), storage.putNew(...args)),
  }
}

/** The same, for Cloudflare's cache: no clearing once the work was given up on. */
export function stoppableCache(cache: ImageCache, stopped: () => boolean): ImageCache {
  return {
    clear: async (keys) => {
      if (stopped()) throw new Error('This work was stopped.')
      return cache.clear(keys)
    },
  }
}

/** The object keys of one upload's files, from a checked file key. */
export const uploadFiles = {
  /** The file as the browser sent it, in the originals bucket. */
  upload: (key: string): string => `tmp/${checked(key)}/upload`,
  /** The original, re-encoded, in the originals bucket. */
  original: (key: string, extension: string): string => {
    if (!/^(jpg|png|webp)$/.test(extension)) throw new Error('That isn\'t an original\'s extension.')
    return `f/${checked(key)}/original.${extension}`
  },
  /** One web size, in the web bucket. */
  web: (key: string, version: number, width: number): string => {
    if (!webVersions.includes(version)) throw new Error('That isn\'t a version of the web sizes.')
    if (!Number.isInteger(width) || width < 16 || width > 4_096) throw new Error('That isn\'t a web width.')
    return `w${version}/${checked(key)}/${width}.webp`
  },
}

/** The web sizes' version new uploads are made at. */
export const currentWebVersion = webVersions[webVersions.length - 1] ?? 1

/** A link signed for one request to one object, and when it runs out. */
export type SignedLink = { readonly url: string; readonly expiresAt: Date }

/**
 * Signed links for one upload's files: how the browser and the processor reach R2, each for one
 * object, one method and a few minutes, with every header fixed. Only upload routes get these.
 */
export type UploadLinks = {
  /**
   * For the browser: PUT the file, with exactly this Content-Type and Content-Length (the size the
   * panel declared), within 10 minutes.
   */
  browserUpload(key: string, contentType: string, bytes: number): Promise<SignedLink>
  /** For the processor: GET the upload, within 5 minutes. */
  processorRead(key: string): Promise<string>
  /** For the processor: PUT the original, with exactly these headers, within 5 minutes. */
  processorOriginal(key: string, extension: string, headers: Readonly<Record<string, string>>): Promise<string>
  /** For the processor: PUT one web size, with exactly these headers, within 5 minutes. */
  processorWeb(key: string, version: number, width: number, headers: Readonly<Record<string, string>>): Promise<string>
}

/** How long each kind of link lasts, in seconds. */
export const linkLifetimes = { browser: 600, processor: 300 } as const

// Signed links, and reading and writing through them. The processor reaches nothing but Cloudflare
// R2's address for BI's account, and only the paths BI's uploads use: it can't be pointed at any
// other address, and follows no redirects. Links are never logged: they carry signatures.
import { originalExtension, type ImageType } from './contract.js'

/** How long one read or write may take, and the most of an error answer that's read. */
export const linkLimits = { readTimeoutMs: 20_000, writeTimeoutMs: 15_000, maxLinkLength: 4_096 } as const

export type Fetch = (request: Request) => Promise<Response>

export type Link = {
  readonly url: URL
  readonly bucket: string
  /** The file key, 32 hex digits, that every path of one upload shares. */
  readonly key: string
}

// R2's bucket names: 3 to 63 lowercase letters, digits and hyphens.
const bucketName = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/
const uploadPath = /^tmp\/([0-9a-f]{32})\/upload$/
const originalPath = /^f\/([0-9a-f]{32})\/original\.([a-z]{3,4})$/
const webPath = /^w([1-9][0-9]{0,2})\/([0-9a-f]{32})\/([1-9][0-9]{1,3})\.webp$/

/** Checks a link's address and signature parameters, and splits it into bucket and object key. */
function parseLink(text: unknown, accountId: string): { url: URL; bucket: string; objectKey: string } | null {
  if (typeof text !== 'string' || text.length > linkLimits.maxLinkLength) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (
    // Exactly as written: a link that parsing would tidy (dot segments, odd escapes) isn't one BI signed.
    url.href !== text ||
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    url.hash !== '' ||
    url.hostname !== `${accountId}.r2.cloudflarestorage.com`
  ) {
    return null
  }
  // A presigned link: signed with SigV4, in its query.
  const query = url.searchParams
  if (query.get('X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256' || !/^[0-9a-f]{64}$/.test(query.get('X-Amz-Signature') ?? '')) {
    return null
  }
  const [, bucket, ...rest] = url.pathname.split('/')
  if (bucket === undefined || !bucketName.test(bucket) || rest.length === 0) return null
  return { url, bucket, objectKey: rest.join('/') }
}

/** The upload as the browser sent it: tmp/{key}/upload. */
export function uploadLink(text: unknown, accountId: string): Link | null {
  const link = parseLink(text, accountId)
  const key = link === null ? undefined : uploadPath.exec(link.objectKey)?.[1]
  return link === null || key === undefined ? null : { url: link.url, bucket: link.bucket, key }
}

/** Where the original goes: f/{key}/original.{extension}. */
export function originalLink(text: unknown, accountId: string): (Link & { readonly extension: string }) | null {
  const link = parseLink(text, accountId)
  const match = link === null ? null : originalPath.exec(link.objectKey)
  if (link === null || match === null || match[1] === undefined || match[2] === undefined) return null
  if (!Object.values(originalExtension).includes(match[2])) return null
  return { url: link.url, bucket: link.bucket, key: match[1], extension: match[2] }
}

/** Where one web size goes: w{version}/{key}/{width}.webp. */
export function webLink(text: unknown, accountId: string): (Link & { readonly width: number }) | null {
  const link = parseLink(text, accountId)
  const match = link === null ? null : webPath.exec(link.objectKey)
  if (link === null || match === null || match[2] === undefined || match[3] === undefined) return null
  return { url: link.url, bucket: link.bucket, key: match[2], width: Number(match[3]) }
}

/** Whether the original's link was signed for this type. */
export function extensionFits(extension: string, type: ImageType): boolean {
  return originalExtension[type] === extension
}

export type ReadResult = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly refused: 'bytes' | 'missing' }

/** Reads the upload, stopping as soon as it's over the limit. Throws if R2 can't be read. */
export async function readUpload(fetch: Fetch, link: Link, maxBytes: number): Promise<ReadResult> {
  const response = await fetch(
    new Request(link.url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(linkLimits.readTimeoutMs) }),
  )
  if (response.status === 404) {
    await response.body?.cancel()
    return { ok: false, refused: 'missing' }
  }
  if (response.status !== 200) {
    await response.body?.cancel()
    throw new Error(`R2 refused to read the upload: ${response.status}.`)
  }
  const declared = Number(response.headers.get('Content-Length') ?? 'NaN')
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    return { ok: false, refused: 'bytes' }
  }
  const bytes = await readCapped(response.body, maxBytes)
  return bytes === null ? { ok: false, refused: 'bytes' } : { ok: true, bytes }
}

/** Writes one file. Throws unless R2 says it's stored. */
export async function writeFile(fetch: Fetch, link: Link, body: Uint8Array, headers: Readonly<Record<string, string>>): Promise<void> {
  const response = await fetch(
    new Request(link.url, {
      method: 'PUT',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(linkLimits.writeTimeoutMs),
    }),
  )
  await response.body?.cancel()
  if (response.status !== 200) throw new Error(`R2 refused to write a file: ${response.status}.`)
}

/** A stream's bytes, or null as soon as there are more than max. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (body === null) return new Uint8Array(0)
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

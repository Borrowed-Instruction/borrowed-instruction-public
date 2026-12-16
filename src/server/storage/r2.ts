// The only file that talks to Cloudflare R2, through its S3 API: one fixed address built from the
// account's id, every request signed with the token's keys (aws4fetch), with a time limit, a cap on
// what's read, and no redirects. Bucket names come from the settings; object keys from the callers,
// checked here again before they go into an address.
import { AwsClient } from 'aws4fetch'
import type { StorageSettings } from '../settings.js'
import { keptBuckets, linkLifetimes, uploadFiles, type Bucket, type Storage, type UploadLinks } from './storage.js'

/** How long one request may take; the most of an answer that's read; the most pages of one listing. */
export const r2Limits = { timeoutMs: 8_000, maxAnswerBytes: 1_000_000, maxListPages: 5 } as const

// Every key BI writes: letters, digits, and . _ - between slashes. Nothing that needs escaping, and
// no "." or ".." parts.
const objectKey = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/
const keyPrefix = /^([A-Za-z0-9_-][A-Za-z0-9._-]*\/)+$/

type Fetch = (request: Request) => Promise<Response>

type Options = { readonly fetch?: Fetch; readonly timeoutMs?: number }

const unreadable = () => new Error('R2\'s listing wasn\'t in the shape BI reads.')

export function createR2Storage(settings: StorageSettings, options: Options = {}): Storage {
  const send: Fetch = options.fetch ?? ((request) => fetch(request))
  const timeoutMs = options.timeoutMs ?? r2Limits.timeoutMs
  const origin = `https://${settings.accountId}.r2.cloudflarestorage.com`
  // No retries inside the signer: the outbox retries a failed job itself, with a growing wait.
  const signer = new AwsClient({
    accessKeyId: settings.accessKeyId,
    secretAccessKey: settings.secretAccessKey,
    service: 's3',
    region: 'auto',
    retries: 0,
  })

  // An object's address. The key is checked every time: an empty or odd one never reaches R2.
  const address = (bucket: Bucket, key: string): string => {
    if (!objectKey.test(key) || key.length > 512) throw new Error('That isn\'t an object key BI uses.')
    return `${origin}/${settings.buckets[bucket]}/${key}`
  }

  // Signs and sends one request, and answers its status and (capped) text. Never follows a redirect.
  const call = async (method: string, url: string, headers: Record<string, string> = {}, body?: string) => {
    const signed = await signer.sign(url, { method, headers, ...(body === undefined ? {} : { body }) })
    const request = new Request(signed, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    const response = await send(request)
    const text = await cappedText(response)
    return { status: response.status, text }
  }

  // R2's errors name what went wrong in a <Code>; the rest of the answer isn't passed on.
  const refused = (what: string, answer: { status: number; text: string }): Error => {
    const code = /<Code>([A-Za-z0-9]{1,60})<\/Code>/.exec(answer.text)?.[1]
    return new Error(`R2 refused to ${what}: ${answer.status}${code === undefined ? '' : ` ${code}`}.`)
  }

  return {
    async list(bucket, prefix) {
      if (!keyPrefix.test(prefix) || prefix.length > 512) throw new Error('That isn\'t a prefix BI uses.')
      const keys: string[] = []
      let token: string | undefined
      for (let page = 0; page < r2Limits.maxListPages; page += 1) {
        const query = new URLSearchParams({ 'list-type': '2', prefix })
        if (token !== undefined) query.set('continuation-token', token)
        const answer = await call('GET', `${origin}/${settings.buckets[bucket]}?${query.toString()}`)
        if (answer.status !== 200 || !answer.text.includes('<ListBucketResult')) throw refused('list files', answer)
        // Each listed object is one <Contents> entry, with one <Key> and one <Size>. The counts must
        // agree across the whole answer, so nothing listed is passed over unseen; a listing in any
        // other shape stops the job rather than look empty or complete.
        const count = (tag: string) => answer.text.split(tag).length - 1
        const entries = answer.text.split('<Contents>').slice(1)
        const truncated = /<IsTruncated>(true|false)<\/IsTruncated>/.exec(answer.text)?.[1]
        const keyCount = /<KeyCount>(\d{1,6})<\/KeyCount>/.exec(answer.text)?.[1]
        if (
          truncated === undefined ||
          count('<IsTruncated>') !== 1 ||
          ['</Contents>', '<Key>', '</Key>', '<Size>', '</Size>'].some((tag) => count(tag) !== entries.length) ||
          (keyCount !== undefined && Number(keyCount) !== entries.length)
        ) {
          throw unreadable()
        }
        for (const rest of entries) {
          const end = rest.indexOf('</Contents>')
          if (end === -1) throw unreadable()
          const entry = rest.slice(0, end)
          const key = /<Key>([^<]*)<\/Key>/.exec(entry)?.[1]
          const size = /<Size>(\d{1,15})<\/Size>/.exec(entry)?.[1]
          // One of each, inside this entry: the counts above then leave none anywhere else.
          if (key === undefined || size === undefined) throw unreadable()
          // An empty "folder" object, which Cloudflare's dashboard makes for Add folder. It holds
          // nothing, so it's passed over: never moved, never deleted.
          if (size === '0' && key.startsWith(prefix) && keyPrefix.test(key)) continue
          // Anything else unexpected stops the job, rather than being moved or deleted by a guessed
          // name. The name goes in the error, which only the operators can read.
          if (!objectKey.test(key) || !key.startsWith(prefix)) {
            throw new Error(`R2 listed a file with a name BI doesn't use: ${JSON.stringify(key.slice(0, 160))}`)
          }
          keys.push(key)
        }
        if (truncated === 'false') return keys
        token = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(answer.text)?.[1]
        if (token === undefined) throw new Error('R2\'s listing was cut short, with no way to continue.')
        token = unescapeXml(token)
      }
      throw new Error('There are more files under that prefix than BI ever writes.')
    },

    async copy(from, to) {
      // The record is only ever written new; evidence is added to, never over (the caller skips what's there).
      if (to.bucket === 'record') throw new Error('Nothing is copied into the record bucket.')
      // The source travels in a header, as /bucket/key; address() has checked both keys.
      address(from.bucket, from.key)
      const answer = await call('PUT', address(to.bucket, to.key), {
        'x-amz-copy-source': `/${settings.buckets[from.bucket]}/${from.key}`,
      })
      // A copy can answer 200 and still carry an error in its body.
      if (answer.status !== 200 || !answer.text.includes('<CopyObjectResult') || answer.text.includes('<Error>')) {
        throw refused('copy a file', answer)
      }
    },

    async remove(bucket, keys) {
      if (keptBuckets.includes(bucket)) throw new Error('Nothing is ever deleted from the evidence or record buckets.')
      for (const key of keys) {
        const answer = await call('DELETE', address(bucket, key))
        // Already gone is fine: the job may be running a second time.
        if (answer.status !== 204 && answer.status !== 200 && answer.status !== 404) throw refused('delete a file', answer)
      }
    },

    async read(bucket, key) {
      const answer = await call('GET', address(bucket, key))
      if (answer.status === 404) return null
      if (answer.status !== 200) throw refused('read a file', answer)
      return answer.text
    },

    async putNew(bucket, key, body, contentType) {
      const answer = await call('PUT', address(bucket, key), { 'Content-Type': contentType, 'If-None-Match': '*' }, body)
      if (answer.status === 412) return 'exists'
      if (answer.status !== 200) throw refused('write a file', answer)
      return 'written'
    },
  }
}

/**
 * Signed links for uploads: each for one object, one method and a few minutes, with every header the
 * request will carry signed into it (allHeaders), so the browser can't send another type or another
 * size than it declared, and the processor can't change a web size's cache rule. Only the upload's
 * own paths, from a checked key.
 * Nothing is sent to R2 here: signing happens on this machine.
 */
export function createUploadLinks(settings: StorageSettings, now: () => Date = () => new Date()): UploadLinks {
  const origin = `https://${settings.accountId}.r2.cloudflarestorage.com`
  const signer = new AwsClient({
    accessKeyId: settings.accessKeyId,
    secretAccessKey: settings.secretAccessKey,
    service: 's3',
    region: 'auto',
    retries: 0,
  })

  const sign = async (method: 'GET' | 'PUT', bucket: Bucket, key: string, headers: Readonly<Record<string, string>>, seconds: number) => {
    if (!objectKey.test(key) || key.length > 512) throw new Error('That isn\'t an object key BI uses.')
    const signedAt = now()
    const url = new URL(`${origin}/${settings.buckets[bucket]}/${key}`)
    url.searchParams.set('X-Amz-Expires', String(seconds))
    const datetime = signedAt.toISOString().replace(/[:-]|\.\d{3}/g, '')
    const signed = await signer.sign(url.toString(), {
      method,
      headers: { ...headers },
      aws: { signQuery: true, allHeaders: true, datetime },
    })
    return { url: signed.url, expiresAt: new Date(signedAt.getTime() + seconds * 1000) }
  }

  return {
    browserUpload: async (key, contentType, bytes) => {
      if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error('That isn\'t a file\'s size.')
      return sign('PUT', 'originals', uploadFiles.upload(key), { 'Content-Type': contentType, 'Content-Length': String(bytes) }, linkLifetimes.browser)
    },
    processorRead: async (key) => (await sign('GET', 'originals', uploadFiles.upload(key), {}, linkLifetimes.processor)).url,
    processorOriginal: async (key, extension, headers) =>
      (await sign('PUT', 'originals', uploadFiles.original(key, extension), headers, linkLifetimes.processor)).url,
    processorWeb: async (key, version, width, headers) =>
      (await sign('PUT', 'web', uploadFiles.web(key, version, width), headers, linkLifetimes.processor)).url,
  }
}

async function cappedText(response: Response): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > r2Limits.maxAnswerBytes) {
      await reader.cancel()
      throw new Error('R2\'s answer was larger than BI reads.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function unescapeXml(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', '\'')
    .replaceAll('&amp;', '&')
}

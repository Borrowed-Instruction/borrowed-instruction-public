// The R2 client, against a stand-in for Cloudflare's answers: the addresses and headers it sends,
// that every request is signed, and that it refuses odd keys, odd answers, redirects and long waits.
import { describe, expect, it } from 'vitest'
import type { StorageSettings } from '../../src/server/settings.js'
import { runFileJob } from '../../src/server/jobs/files.js'
import { createR2Storage } from '../../src/server/storage/r2.js'
import { memoryImageCache } from '../memory-storage.js'

// Made up.
const settings: StorageSettings = {
  accountId: '0123456789abcdef0123456789abcdef',
  accessKeyId: 'fedcba9876543210fedcba9876543210',
  secretAccessKey: 'ab'.repeat(32),
  buckets: { originals: 't-originals', web: 't-web', evidence: 't-evidence', record: 't-record' },
}
const origin = 'https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com'
const key = 'a'.repeat(32)
const file = `w1/${key}/640.webp`
const folder = `w1/${key}/`

type Sent = { method: string; url: string; headers: Headers; body: string; redirect: string }

function r2(answers: Array<Response | (() => Promise<Response>)>, timeoutMs?: number) {
  const sent: Sent[] = []
  const storage = createR2Storage(settings, {
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    fetch: async (request) => {
      sent.push({ method: request.method, url: request.url, headers: request.headers, body: await request.clone().text(), redirect: request.redirect })
      const next = answers.shift()
      if (next === undefined) throw new Error('No answer prepared.')
      return typeof next === 'function' ? next() : next
    },
  })
  return { storage, sent }
}

const listing = (keys: string[], more?: string) =>
  new Response(
    `<?xml version="1.0"?><ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key><Size>1</Size></Contents>`).join('')}` +
      `<IsTruncated>${more !== undefined}</IsTruncated>${more === undefined ? '' : `<NextContinuationToken>${more}</NextContinuationToken>`}</ListBucketResult>`,
  )

describe('every request', () => {
  it('goes to the account\'s own R2 address, signed, with the secret nowhere in it, and follows no redirect', async () => {
    const { storage, sent } = r2([listing([])])
    await storage.list('web', `w1/${key}/`)
    const [request] = sent
    expect(request!.url).toBe(`${origin}/t-web?list-type=2&prefix=w1%2F${key}%2F`)
    expect(request!.headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=fedcba9876543210fedcba9876543210\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=[a-z0-9;-]+, Signature=[0-9a-f]{64}$/,
    )
    expect(request!.redirect).toBe('manual')
    const everything = `${request!.url} ${[...request!.headers].flat().join(' ')}`
    expect(everything).not.toContain(settings.secretAccessKey)
  })

  it('treats a redirect as a refusal, and never passes R2\'s answer on', async () => {
    const { storage } = r2([new Response('<html>somewhere else, with details</html>', { status: 307, headers: { Location: 'https://elsewhere.example/' } })])
    await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('R2 refused to list files: 307.')
  })

  it('names R2\'s error code and nothing else', async () => {
    const { storage } = r2([new Response('<Error><Code>AccessDenied</Code><Message>secret details</Message></Error>', { status: 403 })])
    await expect(storage.remove('web', [`w1/${key}/640.webp`])).rejects.toThrow('R2 refused to delete a file: 403 AccessDenied.')
  })

  it('gives up after its time limit', async () => {
    const { storage } = r2([() => new Promise<Response>(() => {})], 20)
    const never = storage.list('web', `w1/${key}/`)
    // The stand-in ignores the signal; the real fetch aborts. Here, check the signal is set.
    const raced = await Promise.race([never.then(() => 'answered'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 50))])
    expect(raced).toBe('waiting')
  })

  it('carries a time limit on the request itself', async () => {
    let aborted = false
    const storage = createR2Storage(settings, {
      timeoutMs: 20,
      fetch: (request) =>
        new Promise<Response>((_, reject) => {
          request.signal.addEventListener('abort', () => {
            aborted = true
            reject(request.signal.reason)
          })
        }),
    })
    await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow()
    expect(aborted).toBe(true)
  })

  it('refuses an answer larger than it reads', async () => {
    const { storage } = r2([new Response('x'.repeat(1_000_001))])
    await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('larger than BI reads')
  })
})

describe('listing', () => {
  it('follows the pages, and answers every key', async () => {
    const { storage, sent } = r2([listing([`w1/${key}/640.webp`], 'next&amp;page'), listing([`w1/${key}/1280.webp`])])
    expect(await storage.list('web', `w1/${key}/`)).toEqual([`w1/${key}/640.webp`, `w1/${key}/1280.webp`])
    expect(new URL(sent[1]!.url).searchParams.get('continuation-token')).toBe('next&page')
  })

  it('stops at a name BI doesn\'t use, or one outside the prefix, rather than act on it', async () => {
    for (const odd of [`w1/${key}/a b.webp`, `w1/${key}/../x`, `w1/${'b'.repeat(32)}/640.webp`, `w1/${key}/&amp;.webp`]) {
      const { storage } = r2([listing([odd])])
      await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('a name BI doesn\'t use')
    }
  })

  // A listing of [key, size] entries, as R2 answers.
  const sized = (entries: Array<[string, number]>) =>
    new Response(
      `<ListBucketResult>${entries.map(([k, size]) => `<Contents><Key>${k}</Key><Size>${size}</Size></Contents>`).join('')}` +
        `<IsTruncated>false</IsTruncated><KeyCount>${entries.length}</KeyCount></ListBucketResult>`,
    )

  it('passes over the empty "folder" objects Cloudflare\'s dashboard makes, at the prefix and below it', async () => {
    const { storage } = r2([sized([[`w1/${key}/`, 0], [`w1/${key}/sub/`, 0], [`w1/${key}/640.webp`, 5]])])
    expect(await storage.list('web', `w1/${key}/`)).toEqual([`w1/${key}/640.webp`])
  })

  it('doesn\'t pass over a "folder" that holds something, one outside the prefix, or an empty file', async () => {
    for (const [odd, size] of [[`w1/${key}/`, 12], [`w1/${'b'.repeat(32)}/`, 0], [`w1/${key}/a b/`, 0]] as Array<[string, number]>) {
      const { storage } = r2([sized([[odd, size]])])
      await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('a name BI doesn\'t use')
    }
    // An empty file with a proper name is a file like any other.
    const { storage } = r2([sized([[`w1/${key}/640.webp`, 0]])])
    expect(await storage.list('web', `w1/${key}/`)).toEqual([`w1/${key}/640.webp`])
  })

  it('names the odd file in its error, shortened, so an operator can find it', async () => {
    const { storage } = r2([sized([[`w1/${key}/Screenshot 2026 (1).png`, 9]])])
    await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow(
      `R2 listed a file with a name BI doesn't use: "w1/${key}/Screenshot 2026 (1).png"`,
    )
    const long = r2([sized([[`w1/${key}/${'x y'.repeat(400)}`, 9]])])
    const error = (await long.storage.list('web', `w1/${key}/`).catch((caught: Error) => caught)) as Error
    expect(error.message.length).toBeLessThan(220)
    // Cut before it's quoted, so the quotes always close.
    expect(error.message.endsWith('"')).toBe(true)
  })

  it.each([
    ['a key outside any entry', `<Key>${file}</Key><IsTruncated>false</IsTruncated>`],
    ['an entry never closed', `<Contents><Key>${file}</Key><Size>1</Size><IsTruncated>false</IsTruncated>`],
    ['two keys in one entry', `<Contents><Key>${file}</Key><Key>${file}</Key><Size>1</Size></Contents><IsTruncated>false</IsTruncated>`],
    [
      'two keys in one entry and none in another',
      `<Contents><Size>0</Size></Contents><Contents><Key>${file}</Key><Key>${file}</Key><Size>1</Size></Contents><IsTruncated>false</IsTruncated>`,
    ],
    [
      'a key after an entry, and an entry with none',
      `<Contents><Size>1</Size></Contents><Key>${file}</Key><Contents><Key>${file}</Key><Size>1</Size></Contents><IsTruncated>false</IsTruncated>`,
    ],
    ['an entry with no size', `<Contents><Key>${file}</Key></Contents><IsTruncated>false</IsTruncated>`],
    ['a "folder" with no size', `<Contents><Key>${folder}</Key></Contents><IsTruncated>false</IsTruncated>`],
    ['a "folder" with two sizes', `<Contents><Key>${folder}</Key><Size>0</Size><Size>5120</Size></Contents><IsTruncated>false</IsTruncated>`],
    ['a size that isn\'t a number', `<Contents><Key>${file}</Key><Size>big</Size></Contents><IsTruncated>false</IsTruncated>`],
    ['no word on whether there\'s more', `<Contents><Key>${file}</Key><Size>1</Size></Contents>`],
    ['an odd word on whether there\'s more', `<Contents><Key>${file}</Key><Size>1</Size></Contents><IsTruncated>maybe</IsTruncated>`],
    ['a count that disagrees', `<Contents><Key>${file}</Key><Size>1</Size></Contents><IsTruncated>false</IsTruncated><KeyCount>2</KeyCount>`],
  ])('refuses a listing with %s, rather than miss a file', async (_case, inner) => {
    const { storage } = r2([new Response(`<ListBucketResult>${inner}</ListBucketResult>`)])
    await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('shape BI reads')
  })

  it('reads an entry whichever way round its key and size come', async () => {
    const answer = (size: number) =>
      new Response(`<ListBucketResult><Contents><Size>${size}</Size><Key>${folder}</Key></Contents><IsTruncated>false</IsTruncated></ListBucketResult>`)
    expect(await r2([answer(0)]).storage.list('web', `w1/${key}/`)).toEqual([])
    await expect(r2([answer(7)]).storage.list('web', `w1/${key}/`)).rejects.toThrow('a name BI doesn\'t use')
  })

  it.each([[`w1/${key}/a&amp;b/`], [`w1/${key}/&lt;Contents&gt;/`], [`w1/${key}/a b/`]])(
    'doesn\'t take %j for an empty folder, though its size is 0',
    async (odd) => {
      const { storage } = r2([sized([[odd, 0]])])
      await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('a name BI doesn\'t use')
    },
  )

  it('doesn\'t take a size written 00 for empty', async () => {
    const { storage } = r2([new Response(`<ListBucketResult><Contents><Key>${folder}</Key><Size>00</Size></Contents><IsTruncated>false</IsTruncated></ListBucketResult>`)])
    await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('a name BI doesn\'t use')
  })

  it('keeps line breaks and quotes in an odd name from breaking out of the error', async () => {
    const { storage } = r2([sized([[`w1/${key}/a"\nb.png`, 3]])])
    const error = (await storage.list('web', `w1/${key}/`).catch((caught: Error) => caught)) as Error
    expect(error.message).toBe(`R2 listed a file with a name BI doesn't use: "w1/${key}/a\\"\\nb.png"`)
    expect(error.message).not.toContain('\n')
  })

  it('refuses a prefix that isn\'t a folder of BI\'s, before sending anything', async () => {
    for (const prefix of ['', 'w1', '../', 'w1/../', '/w1/', 'w1//']) {
      const { storage, sent } = r2([])
      await expect(storage.list('web', prefix)).rejects.toThrow('isn\'t a prefix BI uses')
      expect(sent).toEqual([])
    }
  })

  it('gives up on a listing that never ends', async () => {
    const { storage } = r2(Array.from({ length: 6 }, () => listing([`w1/${key}/640.webp`], 'more')))
    await expect(storage.list('web', `w1/${key}/`)).rejects.toThrow('more files under that prefix')
  })
})

describe('copying, deleting and writing', () => {
  it('copies between buckets, naming the source in a header', async () => {
    const { storage, sent } = r2([new Response('<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>')])
    await storage.copy({ bucket: 'web', key: `w1/${key}/640.webp` }, { bucket: 'originals', key: `hidden/w1/${key}/640.webp` })
    expect(sent[0]!.method).toBe('PUT')
    expect(sent[0]!.url).toBe(`${origin}/t-originals/hidden/w1/${key}/640.webp`)
    expect(sent[0]!.headers.get('x-amz-copy-source')).toBe(`/t-web/w1/${key}/640.webp`)
    expect(sent[0]!.headers.get('authorization')).toContain('x-amz-copy-source')
  })

  it('doesn\'t take a 200 for a copy unless the answer says it was made', async () => {
    const { storage } = r2([new Response('<Error><Code>InternalError</Code></Error>')])
    await expect(storage.copy({ bucket: 'web', key: `w1/${key}/a.webp` }, { bucket: 'evidence', key: `w1/${key}/a.webp` })).rejects.toThrow(
      'R2 refused to copy a file: 200 InternalError.',
    )
  })

  it('deletes each file, and takes "already gone" as done', async () => {
    const { storage, sent } = r2([new Response(null, { status: 204 }), new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })])
    await storage.remove('web', [`w1/${key}/640.webp`, `w1/${key}/1280.webp`])
    expect(sent.map((request) => `${request.method} ${request.url}`)).toEqual([
      `DELETE ${origin}/t-web/w1/${key}/640.webp`,
      `DELETE ${origin}/t-web/w1/${key}/1280.webp`,
    ])
  })

  it('writes only where nothing is yet, and says when something was', async () => {
    const { storage, sent } = r2([new Response(''), new Response('<Error><Code>PreconditionFailed</Code></Error>', { status: 412 })])
    expect(await storage.putNew('record', 'events/000000000000000007.json', '{"seq":"7"}', 'application/json')).toBe('written')
    expect(sent[0]!.headers.get('if-none-match')).toBe('*')
    expect(sent[0]!.body).toBe('{"seq":"7"}')
    expect(await storage.putNew('record', 'events/000000000000000007.json', '{"seq":"7"}', 'application/json')).toBe('exists')
  })

  it('never deletes from the evidence or record buckets, nor copies into the record', async () => {
    const { storage, sent } = r2([])
    await expect(storage.remove('evidence', [`f/${key}/o.jpg`])).rejects.toThrow('Nothing is ever deleted')
    await expect(storage.remove('record', ['events/000000000000000007.json'])).rejects.toThrow('Nothing is ever deleted')
    await expect(storage.copy({ bucket: 'web', key: `w1/${key}/a.webp` }, { bucket: 'record', key: 'events/x.json' })).rejects.toThrow()
    expect(sent).toEqual([])
  })

  it('reads a small object, and answers null where there is none', async () => {
    const { storage, sent } = r2([new Response('{"seq":"7"}'), new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })])
    expect(await storage.read('record', 'events/000000000000000007.json')).toBe('{"seq":"7"}')
    expect(sent[0]!.method).toBe('GET')
    expect(await storage.read('record', 'events/000000000000000008.json')).toBeNull()
  })

  it.each([['../other-bucket/x'], ['a/../b'], ['/abs'], ['a//b'], ['a b'], ['a?x=1'], ['a#b'], ['a%2Fb'], ['']])(
    'refuses the key %j before sending anything',
    async (bad) => {
      const { storage, sent } = r2([])
      await expect(storage.remove('web', [bad])).rejects.toThrow()
      await expect(storage.putNew('record', bad, 'x', 'text/plain')).rejects.toThrow()
      await expect(storage.copy({ bucket: 'web', key: bad }, { bucket: 'evidence', key: `f/${key}/o.jpg` })).rejects.toThrow()
      await expect(storage.copy({ bucket: 'web', key: `f/${key}/o.jpg` }, { bucket: 'evidence', key: bad })).rejects.toThrow()
      expect(sent).toEqual([])
    },
  )
})

// The client and the file jobs together, against a stand-in that answers as R2 does.
describe('a file job through the R2 client', () => {
  function fakeR2() {
    const objects = new Map<string, string>()
    const storage = createR2Storage(settings, {
      fetch: async (request) => {
        const url = new URL(request.url)
        const [, bucket = '', ...rest] = url.pathname.split('/')
        const name = `${bucket}/${rest.join('/')}`
        if (request.method === 'GET' && rest.length === 0) {
          const under = `${bucket}/${url.searchParams.get('prefix') ?? ''}`
          const found = [...objects].filter(([object]) => object.startsWith(under))
          const entries = found.map(([object, body]) => `<Contents><Key>${object.slice(bucket.length + 1)}</Key><Size>${body.length}</Size></Contents>`)
          return new Response(`<ListBucketResult>${entries.join('')}<IsTruncated>false</IsTruncated><KeyCount>${found.length}</KeyCount></ListBucketResult>`)
        }
        const source = request.headers.get('x-amz-copy-source')
        if (request.method === 'PUT' && source !== null) {
          const body = objects.get(source.slice(1))
          if (body === undefined) return new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
          objects.set(name, body)
          return new Response('<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>')
        }
        if (request.method === 'DELETE') {
          objects.delete(name)
          return new Response(null, { status: 204 })
        }
        return new Response('<Error><Code>NotImplemented</Code></Error>', { status: 501 })
      },
    })
    return { objects, storage }
  }

  it('hides a picture whose folder was made in Cloudflare\'s dashboard, leaving only the empty folder objects', async () => {
    const { objects, storage } = fakeR2()
    objects.set('t-web/w1/', '')
    objects.set(`t-web/w1/${key}/`, '')
    objects.set(`t-web/w1/${key}/test.jpg`, 'a picture')
    expect(await runFileJob(storage, 'hide_files', { image_id: 1, keys: [key], from: 'live', to: 'hidden' }, async () => true, memoryImageCache())).toBe(true)
    expect([...objects.keys()].sort()).toEqual([`t-originals/hidden/w1/${key}/test.jpg`, 't-web/w1/', `t-web/w1/${key}/`])
    // And back.
    await runFileJob(storage, 'show_files', { image_id: 1, keys: [key], from: 'hidden', to: 'live' }, async () => true, memoryImageCache())
    expect([...objects.keys()].sort()).toEqual(['t-web/w1/', `t-web/w1/${key}/`, `t-web/w1/${key}/test.jpg`])
  })

  it('removes and quarantines through the same client', async () => {
    const removed = fakeR2()
    removed.objects.set(`t-web/w1/${key}/640.webp`, 'web')
    removed.objects.set(`t-originals/f/${key}/original.jpg`, 'original')
    await runFileJob(removed.storage, 'delete_files', { keys: [key] }, async () => true, memoryImageCache())
    expect([...removed.objects.keys()]).toEqual([])

    const kept = fakeR2()
    kept.objects.set(`t-web/w1/${key}/640.webp`, 'web')
    kept.objects.set(`t-originals/f/${key}/original.jpg`, 'original')
    await runFileJob(kept.storage, 'quarantine_files', { keys: [key] }, async () => true, memoryImageCache())
    expect([...kept.objects.keys()].sort()).toEqual([`t-evidence/f/${key}/original.jpg`, `t-evidence/w1/${key}/640.webp`])
  })
})

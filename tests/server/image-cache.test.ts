// Clearing Cloudflare's cache at the image address (src/server/storage/image-cache.ts), against a
// stand-in for Cloudflare's API: what it sends, and that anything but a clear "done" fails the job.
import { describe, expect, it } from 'vitest'
import type { ImageSettings } from '../../src/server/settings.js'
import { createImageCache, foldersPerCall } from '../../src/server/storage/image-cache.js'

// Made up, in the shapes Cloudflare gives.
const settings: ImageSettings = {
  host: 'img-staging.borrowedinstruction.com',
  zoneId: '89abcdef0123456789abcdef01234567',
  purgeToken: `cfat_${'T0kenT0ken'.repeat(4)}chk`,
}
const key = 'a'.repeat(32)
const other = 'b'.repeat(32)
const done = () => Response.json({ success: true, errors: [], messages: [], result: { id: '023e105f4ecef8ad9ca31a8372d0c353' } })

function cloudflare(answer: (request: Request) => Response | Promise<Response> = done) {
  const requests: { request: Request; body: unknown }[] = []
  const send = async (request: Request) => {
    requests.push({ request, body: JSON.parse(await request.clone().text()) })
    return answer(request)
  }
  return { requests, cache: createImageCache(settings, send) }
}

describe('clearing Cloudflare\'s cache', () => {
  it('asks the zone\'s own address, with the token, to clear each file\'s folder of web sizes', async () => {
    const { requests, cache } = cloudflare()
    await cache.clear([key, other, key])
    expect(requests).toHaveLength(1)
    const [{ request, body }] = requests as [{ request: Request; body: unknown }]
    expect(request.method).toBe('POST')
    expect(request.url).toBe(`https://api.cloudflare.com/client/v4/zones/${settings.zoneId}/purge_cache`)
    expect(request.headers.get('authorization')).toBe(`Bearer ${settings.purgeToken}`)
    expect(request.headers.get('content-type')).toBe('application/json')
    expect(request.redirect).toBe('error')
    expect(request.signal).toBeDefined()
    // By folder, so every width and every copy asked for with a query string goes; no scheme, as
    // Cloudflare asks. Each key once.
    expect(body).toEqual({
      prefixes: [`img-staging.borrowedinstruction.com/w1/${key}/`, `img-staging.borrowedinstruction.com/w1/${other}/`],
    })
  })

  it('sends at most the folders Cloudflare takes in one call, and asks nothing for no files', async () => {
    const { requests, cache } = cloudflare()
    await cache.clear([])
    expect(requests).toEqual([])
    const keys = Array.from({ length: foldersPerCall + 1 }, (_, i) => i.toString(16).padStart(32, '0'))
    await cache.clear(keys)
    expect(requests.map(({ body }) => (body as { prefixes: string[] }).prefixes.length)).toEqual([100, 1])
  })

  it('refuses a key that isn\'t one, before asking anything', async () => {
    const { requests, cache } = cloudflare()
    for (const bad of ['../x', 'A'.repeat(32), `${key}/`, '']) {
      await expect(cache.clear([bad])).rejects.toThrow('That isn\'t a file key.')
    }
    expect(requests).toEqual([])
  })

  it.each([
    ['refused, rate-limited', () => Response.json({ success: false, errors: [{ code: 1134, message: 'Unable to purge' }] }, { status: 429 }), 'HTTP 429, code 1134'],
    ['a 200 that doesn\'t say done', () => Response.json({ success: false, errors: [{ code: 1092 }] }), 'HTTP 200, code 1092'],
    ['a 200 that isn\'t JSON', () => new Response('<html>'), 'HTTP 200'],
    ['a forbidden token', () => Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 403 }), 'HTTP 403, code 10000'],
    ['a server error', () => new Response(null, { status: 502 }), 'HTTP 502'],
    ['an answer too long to read', () => new Response(`{"success":true,"x":"${'y'.repeat(70_000)}"}`), 'HTTP 200'],
  ])('fails on %s, naming the status and codes, never the token', async (_case, answer, expected) => {
    const { cache } = cloudflare(answer)
    const failure = await cache.clear([key]).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).toContain(`Cloudflare didn't clear its cache (${expected}`)
    expect(String(failure)).not.toContain(settings.purgeToken)
    expect(String(failure)).not.toContain('Authentication error')
  })

  it('fails when Cloudflare can\'t be reached, without passing on the reason', async () => {
    const cache = createImageCache(settings, async () => {
      throw new Error(`fetch failed with Bearer ${settings.purgeToken}`)
    })
    const failure = await cache.clear([key]).catch((error: unknown) => error)
    expect(String(failure)).toBe('Error: Cloudflare couldn\'t be reached to clear its cache.')
  })

  it('stops at the first batch Cloudflare refuses', async () => {
    let calls = 0
    const { cache } = cloudflare(() => (++calls === 1 ? Response.json({ success: false }, { status: 429 }) : done()))
    const keys = Array.from({ length: foldersPerCall + 1 }, (_, i) => i.toString(16).padStart(32, '0'))
    await expect(cache.clear(keys)).rejects.toThrow('HTTP 429')
    expect(calls).toBe(1)
  })
})

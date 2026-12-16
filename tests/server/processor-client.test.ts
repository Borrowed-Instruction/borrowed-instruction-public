// The API's client for the picture processor: what it sends, and how it reads every kind of answer.
import { describe, expect, it } from 'vitest'
import { createProcessorClient, madeDisagrees, processorTimeouts, ProcessorFailed } from '../../src/server/processor.js'

// A made-up secret, shaped like the real one.
const settings = { url: 'https://bi-processor.vercel.app', secret: 'f'.repeat(64) }
const limits = { bytes: 26_214_400, pixels: 40_000_000, frames: 200 }

const inspected = {
  ok: true,
  type: 'image/jpeg',
  width: 4000,
  height: 3000,
  frames: 1,
  bytes: 1_234_567,
  sha256: 'a'.repeat(64),
  phash: 'b'.repeat(16),
  pdq: 'c'.repeat(64),
  pdqQuality: 100,
  ms: { read: 120, check: 3, hash: 45 },
}

const made = {
  ok: true,
  type: 'image/jpeg',
  width: 4000,
  height: 3000,
  frames: 1,
  bytes: 2_000_000,
  web: [{ width: 320, madeWidth: 320, bytes: 9_000 }],
  tone: '#8a86b8',
  hue: 245,
  ms: { read: 100, original: 400, web320: 30, tone: 2, write: 200 },
}

function answering(status: number, body: unknown) {
  const sent: Request[] = []
  const client = createProcessorClient(settings, async (request) => {
    sent.push(request)
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  })
  return { client, sent }
}

describe('the processor client', () => {
  it('posts JSON to the processor\'s fixed address, with the secret, refusing redirects, within a time limit', async () => {
    const { client, sent } = answering(200, inspected)
    await client.inspect({ upload: 'https://example.test/link', limits })
    const [request] = sent
    expect(request?.url).toBe('https://bi-processor.vercel.app/api/inspect')
    expect(request?.method).toBe('POST')
    expect(request?.redirect).toBe('error')
    expect(request?.headers.get('Authorization')).toBe(`Bearer ${settings.secret}`)
    expect(request?.headers.get('Content-Type')).toBe('application/json')
    expect(await request?.json()).toEqual({ upload: 'https://example.test/link', limits })
    expect(processorTimeouts.inspect + processorTimeouts.make).toBeLessThan(90_000)
  })

  it('reads a 200 as the processor\'s facts, checked against the contract', async () => {
    expect(await answering(200, inspected).client.inspect({ upload: 'x', limits })).toEqual(inspected)
    expect(await answering(200, made).client.make({ upload: 'x', limits, sha256: 'a'.repeat(64), original: 'x', web: [] })).toEqual(made)
  })

  it('reads a 422 as a refusal about the file', async () => {
    expect(await answering(422, { ok: false, refused: 'type' }).client.inspect({ upload: 'x', limits })).toEqual({ ok: false, refused: 'type' })
  })

  it('treats every other answer, and any answer in another shape, as a failure, never a refusal', async () => {
    const failures: [number, unknown][] = [
      [401, { error: 'Not allowed.' }],
      [500, { error: 'Something went wrong.' }],
      [502, { error: 'R2' }],
      [503, { error: 'not set up' }],
      [504, ''],
      [200, { ...inspected, type: 'image/avif' }],
      [200, { ...inspected, phash: 'not hex' }],
      [200, { ok: false, refused: 'type' }],
      [422, { ok: false, refused: 'something new' }],
      [200, 'not json'],
    ]
    for (const [status, body] of failures) {
      await expect(answering(status, body).client.inspect({ upload: 'x', limits })).rejects.toBeInstanceOf(ProcessorFailed)
    }
  })

  it('fails when the processor can\'t be reached, and stops reading an answer that\'s too large', async () => {
    const unreachable = createProcessorClient(settings, async () => Promise.reject(new TypeError('fetch failed')))
    await expect(unreachable.inspect({ upload: 'x', limits })).rejects.toBeInstanceOf(ProcessorFailed)
    await expect(answering(200, 'x'.repeat(70_000)).client.inspect({ upload: 'x', limits })).rejects.toThrow('larger')
  })

  it('gives up on make sooner when the caller has less time left', async () => {
    const waitsForever = createProcessorClient(
      settings,
      (request) => new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason))),
    )
    const started = Date.now()
    await expect(waitsForever.make({ upload: 'x', limits, sha256: 'a'.repeat(64), original: 'x', web: [] }, 50)).rejects.toBeInstanceOf(ProcessorFailed)
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('wakes the processor without ever failing', async () => {
    const unreachable = createProcessorClient(settings, async () => Promise.reject(new TypeError('fetch failed')))
    await expect(unreachable.wake()).resolves.toBeUndefined()
    const { client, sent } = answering(204, '')
    await client.wake()
    expect(sent[0]?.url).toBe('https://bi-processor.vercel.app/api/wake')
  })
})

describe('what the processor made', () => {
  const widths = [320]
  const checked = { ...inspected, ok: true as const, type: 'image/jpeg' as const }
  const files = { ...made, ok: true as const, type: 'image/jpeg' as const }

  it('agrees with what it inspected and what it was asked for', () => {
    expect(madeDisagrees(files, checked, widths)).toBeNull()
  })

  it('is refused when its type, its size or its web sizes are not the ones expected', () => {
    expect(madeDisagrees({ ...files, type: 'image/png' }, checked, widths)).toContain('type')
    expect(madeDisagrees({ ...files, width: 4001 }, checked, widths)).toContain('size')
    expect(madeDisagrees({ ...files, height: 2999 }, checked, widths)).toContain('size')
    expect(madeDisagrees(files, checked, [320, 640])).toContain('web sizes')
    expect(madeDisagrees({ ...files, web: [{ width: 640, madeWidth: 640, bytes: 1 }] }, checked, widths)).toContain('web sizes')
    expect(madeDisagrees({ ...files, web: [{ width: 320, madeWidth: 321, bytes: 1 }] }, checked, widths)).toContain('wider')
  })
})

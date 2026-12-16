// Signed links for uploads: each for one object, one method and a few minutes, with every header the
// request will carry signed in. Made on this machine; nothing is sent to R2.
import { describe, expect, it } from 'vitest'
import { createUploadLinks } from '../../src/server/storage/r2.js'
import { uploadFiles } from '../../src/server/storage/storage.js'

// Made-up keys, shaped like the real ones.
const account = '0123456789abcdef0123456789abcdef'
const settings = {
  accountId: account,
  accessKeyId: 'AKIAEXAMPLEEXAMPLE12',
  secretAccessKey: 'x'.repeat(40),
  buckets: { originals: 'bi-staging-originals', web: 'bi-staging-web', evidence: 'bi-staging-evidence', record: 'bi-staging-record' },
}
const at = new Date('2026-11-20T12:00:00Z')
const links = createUploadLinks(settings, () => at)
const key = 'a'.repeat(32)
const signed = (url: string) => new URL(url).searchParams

describe('signed upload links', () => {
  it('lets the browser PUT one upload, with its declared type and size, for 10 minutes', async () => {
    const link = await links.browserUpload(key, 'image/png', 300_000)
    const url = new URL(link.url)
    expect(`${url.origin}${url.pathname}`).toBe(`https://${account}.r2.cloudflarestorage.com/bi-staging-originals/tmp/${key}/upload`)
    expect(signed(link.url).get('X-Amz-Expires')).toBe('600')
    expect(signed(link.url).get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host')
    expect(signed(link.url).get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(signed(link.url).get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    expect(link.expiresAt.toISOString()).toBe('2026-11-20T12:10:00.000Z')
  })

  it('signs a different link for a different type or size', async () => {
    const png = await links.browserUpload(key, 'image/png', 300_000)
    const jpeg = await links.browserUpload(key, 'image/jpeg', 300_000)
    const larger = await links.browserUpload(key, 'image/png', 300_001)
    const signatures = [png, jpeg, larger].map((link) => signed(link.url).get('X-Amz-Signature'))
    expect(new Set(signatures).size).toBe(3)
  })

  it('refuses a size that isn\'t a whole number of bytes', async () => {
    for (const bytes of [0, -1, 1.5, Number.NaN, 2 ** 53]) await expect(links.browserUpload(key, 'image/png', bytes)).rejects.toThrow()
  })

  it('lets the processor read the upload and write its files, for 5 minutes, to the right buckets', async () => {
    const read = await links.processorRead(key)
    const original = await links.processorOriginal(key, 'png', { 'Content-Type': 'image/png' })
    const web = await links.processorWeb(key, 1, 640, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' })
    expect(new URL(read).pathname).toBe(`/bi-staging-originals/tmp/${key}/upload`)
    expect(new URL(original).pathname).toBe(`/bi-staging-originals/f/${key}/original.png`)
    expect(new URL(web).pathname).toBe(`/bi-staging-web/w1/${key}/640.webp`)
    for (const link of [read, original, web]) expect(signed(link).get('X-Amz-Expires')).toBe('300')
    expect(signed(read).get('X-Amz-SignedHeaders')).toBe('host')
    expect(signed(web).get('X-Amz-SignedHeaders')).toBe('cache-control;content-type;host')
  })

  it('refuses anything but a checked key, a known extension, version and width', async () => {
    await expect(links.browserUpload('../etc', 'image/png', 1)).rejects.toThrow()
    await expect(links.processorOriginal(key, 'svg', {})).rejects.toThrow()
    await expect(links.processorWeb(key, 2, 640, {})).rejects.toThrow()
    await expect(links.processorWeb(key, 1, 99_999, {})).rejects.toThrow()
    expect(() => uploadFiles.upload(key.toUpperCase())).toThrow()
  })
})

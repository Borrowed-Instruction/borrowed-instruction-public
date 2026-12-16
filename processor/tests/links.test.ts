import { describe, expect, it } from 'vitest'
import { originalLink, readCapped, readUpload, uploadLink, webLink, writeFile, type Fetch } from '../src/links.js'
import { account, fileKey, links, signed } from './pictures.js'

describe('signed links', () => {
  it('takes links to BI\'s own paths, at R2\'s address for BI\'s account', () => {
    expect(uploadLink(links.upload(), account)).toMatchObject({ bucket: 'bi-staging-originals', key: fileKey })
    expect(originalLink(links.original('jpg'), account)).toMatchObject({ key: fileKey, extension: 'jpg' })
    expect(webLink(links.web(640), account)).toMatchObject({ bucket: 'bi-staging-web', key: fileKey, width: 640 })
  })

  it('refuses any other address', () => {
    const good = new URL(links.upload())
    const variants = [
      good.href.replace('https:', 'http:'),
      good.href.replace(account, 'f'.repeat(32)),
      good.href.replace('.r2.cloudflarestorage.com', '.r2.cloudflarestorage.com.example.com'),
      good.href.replace('https://', 'https://user:pass@'),
      good.href.replace('.com/', '.com:8443/'),
      `${good.href}#part`,
      good.href.replace('X-Amz-Signature', 'X-Amz-Nothing'),
      good.href.replace('AWS4-HMAC-SHA256', 'AWS4-HMAC-SHA1'),
      `https://169.254.169.254/bi-staging-originals/tmp/${fileKey}/upload`,
      `${good.href}&${'x'.repeat(5_000)}`,
      42,
      null,
      'not a link',
    ]
    for (const variant of variants) expect(uploadLink(variant, account)).toBeNull()
  })

  it('refuses paths BI doesn\'t use', () => {
    const paths = [
      `tmp/${fileKey}/other`,
      `tmp/${fileKey.slice(1)}/upload`,
      `tmp/${fileKey}/upload/more`,
      `tmp/../tmp/${fileKey}/upload`,
      `f/${fileKey}/upload`,
      `tmp/${fileKey.toUpperCase()}/upload`,
    ]
    for (const path of paths) expect(uploadLink(signed('bi-staging-originals', path), account)).toBeNull()
    expect(uploadLink(signed('Bad_Bucket', `tmp/${fileKey}/upload`), account)).toBeNull()
    expect(originalLink(links.original('svg'), account)).toBeNull()
    expect(originalLink(links.original('jpeg'), account)).toBeNull()
    expect(webLink(links.web(640).replace('.webp', '.png'), account)).toBeNull()
    expect(webLink(links.web(640, fileKey, 0), account)).toBeNull()
  })
})

describe('reading and writing', () => {
  const link = uploadLink(links.upload(), account)!
  const respond = (response: Response): { fetch: Fetch; seen: Request[] } => {
    const seen: Request[] = []
    return {
      seen,
      fetch: async (request) => {
        seen.push(request)
        return response
      },
    }
  }

  it('reads with GET, refusing redirects, within a time limit', async () => {
    const { fetch, seen } = respond(new Response(new Uint8Array([1, 2, 3])))
    expect(await readUpload(fetch, link, 10)).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) })
    expect(seen[0]).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('answers missing when nothing was uploaded', async () => {
    expect(await readUpload(respond(new Response('', { status: 404 })).fetch, link, 10)).toEqual({ ok: false, refused: 'missing' })
  })

  it('stops reading as soon as the file is over the limit', async () => {
    expect(await readUpload(respond(new Response(new Uint8Array(11))).fetch, link, 10)).toEqual({ ok: false, refused: 'bytes' })
    const declared = new Response(new Uint8Array(3), { headers: { 'Content-Length': '999' } })
    expect(await readUpload(respond(declared).fetch, link, 10)).toEqual({ ok: false, refused: 'bytes' })
  })

  it('throws when R2 refuses', async () => {
    await expect(readUpload(respond(new Response('', { status: 403 })).fetch, link, 10)).rejects.toThrow('403')
    await expect(readUpload(respond(new Response('', { status: 302, headers: { Location: 'https://example.com' } })).fetch, link, 10)).rejects.toThrow('302')
  })

  it('writes with PUT and the given headers, and throws unless R2 stored it', async () => {
    const web = webLink(links.web(320), account)!
    const ok = respond(new Response(''))
    await writeFile(ok.fetch, web, new Uint8Array([9]), { 'Content-Type': 'image/webp' })
    expect(ok.seen[0]).toMatchObject({ method: 'PUT', redirect: 'error' })
    expect(ok.seen[0]?.headers.get('Content-Type')).toBe('image/webp')
    await expect(writeFile(respond(new Response('', { status: 403 })).fetch, web, new Uint8Array([9]), {})).rejects.toThrow('403')
  })

  it('caps what it reads from a stream', async () => {
    const stream = new Response(new Uint8Array(100)).body
    expect(await readCapped(stream, 99)).toBeNull()
    expect((await readCapped(new Response(new Uint8Array(100)).body, 100))?.length).toBe(100)
    expect(await readCapped(null, 1)).toEqual(new Uint8Array(0))
  })
})

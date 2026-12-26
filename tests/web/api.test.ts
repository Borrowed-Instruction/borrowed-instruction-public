// The browser's API client (src/web/api.ts): only BI's own address, no redirects, and answers and
// errors read as the API sends them. The one exception, an upload's file sent to R2, goes only to
// BI's own storage, with no cookies, referrer or redirects.
import { describe, expect, it } from 'vitest'
import { uploadHosts } from '../../src/shared/uploads'
import { accountApi, api, apiAddress, ApiError, contributeApi, curatorApi, getJson, readingModeApi, sendFile, sendJson, uploadAddress, uploadApi } from '../../src/web/api'

const origin = 'https://bi.example'

type Sent = { url: URL; init: RequestInit }

function fakeFetch(response: () => Response) {
  const sent: Sent[] = []
  const fetch = async (url: URL, init: RequestInit) => {
    sent.push({ url, init })
    return response()
  }
  return { sent, fetch }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=UTF-8' } })

describe('apiAddress', () => {
  it('takes paths under /api/ on the page\'s own origin', () => {
    expect(apiAddress('/api/home', origin).toString()).toBe('https://bi.example/api/home')
    expect(apiAddress('/api/field?q=red', origin).searchParams.get('q')).toBe('red')
  })

  it('refuses anything else', () => {
    for (const path of ['https://evil.example/api/home', '//evil.example/api/home', '/home', '/apix', 'https://user:pw@bi.example/api/home', '/api/../home']) {
      expect(() => apiAddress(path, origin), path).toThrow('BI only calls its own API.')
    }
  })
})

describe('getJson', () => {
  it('asks for JSON, follows no redirect and reads the answer', async () => {
    const { sent, fetch } = fakeFetch(() => json({ status: 'ok' }))
    await expect(getJson('/api/health', { origin, fetch })).resolves.toEqual({ status: 'ok' })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'same-origin', headers: { Accept: 'application/json' } })
  })

  it('throws the API\'s status and plain message', async () => {
    const { fetch } = fakeFetch(() => json({ error: 'Not found.' }, 404))
    const error = await getJson('/api/images/9', { origin, fetch }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 404, message: 'Not found.' })
  })

  it('refuses an answer that isn\'t JSON', async () => {
    const { fetch } = fakeFetch(() => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    await expect(getJson('/api/home', { origin, fetch })).rejects.toBeInstanceOf(ApiError)
  })
})

describe('sendJson', () => {
  it('sends JSON to BI\'s own API, with the session cookies, following no redirect', async () => {
    const { sent, fetch } = fakeFetch(() => json({ signedIn: true }))
    await expect(sendJson('POST', '/api/auth/sign-in', { email: 'a@b.test', password: 'x' }, { origin, fetch })).resolves.toEqual({
      signedIn: true,
    })
    expect(sent[0]?.init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.test', password: 'x' }),
    })
  })

  it('refuses another site\'s address before sending anything', async () => {
    const { sent, fetch } = fakeFetch(() => json({}))
    await expect(sendJson('POST', 'https://evil.example/api/auth/sign-in', {}, { origin, fetch })).rejects.toThrow('BI only calls its own API.')
    expect(sent).toEqual([])
  })

  it('sends DELETE as JSON too, which the API\'s cross-site check asks for', async () => {
    const { sent, fetch } = fakeFetch(() => json({ closed: true }))
    await sendJson('DELETE', '/api/uploads/7', undefined, { origin, fetch })
    expect(sent[0]?.init).toMatchObject({ method: 'DELETE', body: '{}', headers: { 'Content-Type': 'application/json' } })
  })

  it('lets a request outlive the page only when asked', async () => {
    const { sent, fetch } = fakeFetch(() => json({ closed: true }))
    await sendJson('DELETE', '/api/uploads/7', {}, { origin, fetch })
    await sendJson('DELETE', '/api/uploads/7', {}, { origin, fetch, keepalive: true })
    expect(sent[0]?.init).not.toHaveProperty('keepalive')
    expect(sent[1]?.init).toMatchObject({ keepalive: true })
  })
})

const r2 = `https://${uploadHosts[0]}`
const signed = `${r2}/bi-staging-originals/tmp/abc.jpg?X-Amz-Signature=x`

describe('uploadAddress', () => {
  it('takes a signed link at BI\'s own storage', () => {
    expect(uploadAddress(signed).hostname).toBe(uploadHosts[0])
  })

  it('refuses any other address', () => {
    for (const link of [
      signed.replace('https:', 'http:'),
      'https://evil.example/tmp/abc.jpg',
      `https://${uploadHosts[0]}.evil.example/tmp/abc.jpg`,
      `https://evil.example/${uploadHosts[0]}/tmp/abc.jpg`,
      `${r2}:8443/tmp/abc.jpg`,
      `https://user:pw@${uploadHosts[0]}/tmp/abc.jpg`,
      'https://bi.example/api/uploads',
    ]) {
      expect(() => uploadAddress(link), link).toThrow('BI sends files only to its own storage.')
    }
  })
})

describe('sendFile', () => {
  const file = new Blob(['picture'], { type: 'image/jpeg' })

  it('PUTs the file with only its signed type, and no cookies, referrer, redirect or cache', async () => {
    const { sent, fetch } = fakeFetch(() => new Response(null, { status: 200 }))
    await sendFile(signed, file, 'image/jpeg', { fetch })
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url.toString()).toBe(signed)
    expect(sent[0]?.init).toEqual({
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: file,
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
    })
  })

  it('sends nothing to any other address', async () => {
    const { sent, fetch } = fakeFetch(() => new Response(null, { status: 200 }))
    await expect(sendFile('https://evil.example/tmp/abc.jpg', file, 'image/jpeg', { fetch })).rejects.toThrow('BI sends files only to its own storage.')
    expect(sent).toEqual([])
  })

  it('throws a plain message when storage refuses the file', async () => {
    const { fetch } = fakeFetch(() => new Response('<Error><Code>SignatureDoesNotMatch</Code></Error>', { status: 403 }))
    const error = await sendFile(signed, file, 'image/jpeg', { fetch }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 403, message: 'The picture couldn\'t be sent. Try adding it again.' })
  })
})

describe('uploadApi', () => {
  it('calls the upload routes with the draft\'s id in the address', async () => {
    const { sent, fetch } = fakeFetch(() => json({}))
    await uploadApi.start('image/png', 1234, { origin, fetch })
    await uploadApi.check('42', { origin, fetch })
    await uploadApi.complete('42', { title: 'a', creator: null, year: null, location: null, unknown: ['creator', 'year', 'location'], link: null, labels: ['red'] }, { origin, fetch })
    await uploadApi.close('42', { origin, fetch })
    await uploadApi.status('42', { origin, fetch })
    expect(sent.map((s) => `${String(s.init.method)} ${s.url.pathname}`)).toEqual([
      'POST /api/uploads',
      'POST /api/uploads/42/check',
      'POST /api/uploads/42/complete',
      'DELETE /api/uploads/42',
      'GET /api/uploads/42',
    ])
    expect(sent[0]?.init.body).toBe(JSON.stringify({ type: 'image/png', size: 1234 }))
  })

  it('puts only an upload\'s id in the address', () => {
    const { fetch } = fakeFetch(() => json({}))
    for (const id of ['0', '-1', '1.5', '', '../me', '1/check', '01', '1234567890123456789']) {
      expect(() => uploadApi.status(id, { origin, fetch }), id).toThrow('That isn\'t an upload\'s id.')
    }
  })
})

describe('accountApi', () => {
  it('changes the account with PATCH /api/me, one change at a time', async () => {
    const { sent, fetch } = fakeFetch(() => json({ handle: 'ada27' }))
    await accountApi.update({ handle: 'Ada27' }, { origin, fetch })
    expect(sent[0]?.url.pathname).toBe('/api/me')
    expect(sent[0]?.init).toMatchObject({ method: 'PATCH', body: JSON.stringify({ handle: 'Ada27' }) })
  })

  it('sends an email link\'s token in the body, never the address', async () => {
    const { sent, fetch } = fakeFetch(() => json({ signedIn: true }))
    await accountApi.confirm('abcdefgh12', 'invite', { origin, fetch })
    expect(sent[0]?.url.toString()).toBe('https://bi.example/api/auth/confirm')
    expect(sent[0]?.init.body).toBe(JSON.stringify({ tokenHash: 'abcdefgh12', type: 'invite' }))
  })

  it('sends a code, and the password that starts two-factor sign-in, in the body, never the address', async () => {
    const { sent, fetch } = fakeFetch(() => json({ signedIn: true }))
    await accountApi.code('123456', { origin, fetch })
    await accountApi.startTwoFactor('the password', { origin, fetch })
    await accountApi.turnOnTwoFactor('123456', { origin, fetch })
    await accountApi.turnOffTwoFactor('123456', { origin, fetch })
    expect(sent.map(({ url, init }) => [init.method, url.toString(), init.body])).toEqual([
      ['POST', 'https://bi.example/api/auth/code', JSON.stringify({ code: '123456' })],
      ['POST', 'https://bi.example/api/me/two-factor', JSON.stringify({ currentPassword: 'the password' })],
      ['PUT', 'https://bi.example/api/me/two-factor', JSON.stringify({ code: '123456' })],
      ['DELETE', 'https://bi.example/api/me/two-factor', JSON.stringify({ code: '123456' })],
    ])
  })
})

describe('api', () => {
  it('sends a search\'s terms in one order, so it shares one cached answer', async () => {
    const { sent, fetch } = fakeFetch(() => json({ kind: 'nothing', term: 'x' }))
    await api.field(['red', 'body'], null, { origin, fetch })
    await api.field(['body', 'red'], 12, { origin, fetch })
    expect(sent[0]?.url.search).toBe('?q=body%2Fred')
    expect(sent[1]?.url.search).toBe('?q=body%2Fred&after=12')
  })

  it('puts only whole-number ids in addresses', async () => {
    const { sent, fetch } = fakeFetch(() => json({}))
    await api.picture(3, { origin, fetch })
    await api.article(1, { origin, fetch })
    expect(sent.map((s) => s.url.pathname)).toEqual(['/api/images/3', '/api/articles/1'])
    for (const id of [0, -1, 1.5, Number.NaN, 2 ** 60]) {
      expect(() => api.picture(id, { origin, fetch }), String(id)).toThrow('That isn\'t an id.')
    }
  })

  it('encodes a dictionary term as one value', async () => {
    const { sent, fetch } = fakeFetch(() => json({ term: 'a', definition: null }))
    await api.define('rusty gate&x=1', { origin, fetch })
    expect(sent[0]?.url.searchParams.get('term')).toBe('rusty gate&x=1')
    expect([...(sent[0]?.url.searchParams.keys() ?? [])]).toEqual(['term'])
  })
})

describe('contributeApi', () => {
  it('sends each change as JSON, a PUT\'s and a DELETE\'s too, to its own address', async () => {
    const { sent, fetch } = fakeFetch(() => json({}))
    const options = { origin, fetch }
    await contributeApi.mine(7, options)
    await contributeApi.addLabel(7, 'door', options)
    await contributeApi.deleteLabel(7, 3, options)
    await contributeApi.askRemoval(7, 3, 'Wrong.', options)
    await contributeApi.writeReading(7, 'Mine.', options)
    await contributeApi.deleteReading(20, options)
    await contributeApi.restoreReading(20, options)
    await contributeApi.like(20, true, options)
    await contributeApi.like(20, false, options)
    await contributeApi.save(7, true, options)
    await contributeApi.save(7, false, options)
    await contributeApi.flag(7, {}, 'Not a picture.', options)
    await contributeApi.flag(7, { label: 3 }, 'Rude.', options)
    await contributeApi.flag(7, { reading: 20 }, 'Rude.', options)
    await contributeApi.flag(7, { edit: 5 }, 'Wrong year.', options)
    await contributeApi.editDetails(7, { year: { value: '1988' }, link: { none: true } }, options)
    await contributeApi.deletePicture(7, options)
    expect(sent.map((s) => `${s.init.method} ${s.url.pathname} ${String(s.init.body ?? '')}`)).toEqual([
      'GET /api/me/images/7 ',
      'POST /api/images/7/labels {"text":"door"}',
      'DELETE /api/images/7/labels/3 {}',
      'POST /api/images/7/labels/3/removal {"reason":"Wrong."}',
      'POST /api/images/7/readings {"text":"Mine."}',
      'DELETE /api/readings/20 {}',
      'POST /api/readings/20/restore {}',
      'PUT /api/readings/20/like {}',
      'DELETE /api/readings/20/like {}',
      'PUT /api/images/7/save {}',
      'DELETE /api/images/7/save {}',
      'POST /api/flags {"picture":7,"reason":"Not a picture."}',
      'POST /api/flags {"picture":7,"label":3,"reason":"Rude."}',
      'POST /api/flags {"picture":7,"reading":20,"reason":"Rude."}',
      'POST /api/flags {"picture":7,"edit":5,"reason":"Wrong year."}',
      'PATCH /api/images/7 {"year":{"value":"1988"},"link":{"none":true}}',
      'DELETE /api/images/7 {}',
    ])
    for (const one of sent.slice(1)) expect(one.init.headers).toMatchObject({ 'Content-Type': 'application/json' })
  })

  it('puts only whole-number ids in addresses', () => {
    const { fetch } = fakeFetch(() => json({}))
    expect(() => contributeApi.deleteLabel(7, 0, { origin, fetch })).toThrow('That isn\'t an id.')
    expect(() => contributeApi.flag(7, { label: 1.5 }, 'x', { origin, fetch })).toThrow('That isn\'t an id.')
    expect(() => contributeApi.flag(7, { reading: -1 }, 'x', { origin, fetch })).toThrow('That isn\'t an id.')
    expect(() => contributeApi.editDetails(0, {}, { origin, fetch })).toThrow('That isn\'t an id.')
    expect(() => contributeApi.like(-1, true, { origin, fetch })).toThrow('That isn\'t an id.')
  })
})

describe('curatorApi and readingModeApi', () => {
  it('call My field, Activity and Reading Mode\'s routes, writes as JSON', async () => {
    const { sent, fetch } = fakeFetch(() => json({}))
    const options = { origin, fetch }
    const place = '1765540000000000-label-77'
    await curatorApi.myField([], null, options)
    await curatorApi.myField(['red', 'the sea'], 40, options)
    await curatorApi.activity(null, 20, options)
    await curatorApi.activity(place, 50, options)
    await curatorApi.seen(place, options)
    await readingModeApi.draw([], null, options)
    await readingModeApi.draw([4, 5], 9, options)
    await readingModeApi.addLabel(7, 'door', 9, options)
    await readingModeApi.writeReading(7, 'Mine.', 9, options)
    expect(sent.map((s) => `${s.init.method} ${s.url.pathname}${s.url.search} ${String(s.init.body ?? '')}`)).toEqual([
      'GET /api/me/field ',
      'GET /api/me/field?q=red%2Fthe+sea&after=40 ',
      'GET /api/activity?limit=20 ',
      `GET /api/activity?before=${place}&limit=50 `,
      `POST /api/activity/seen {"until":"${place}"}`,
      'POST /api/reading/draw {"labels":[]}',
      'POST /api/reading/draw {"labels":[4,5],"keep":9}',
      'POST /api/images/7/labels {"text":"door","pairedWith":9}',
      'POST /api/images/7/readings {"text":"Mine.","pairedWith":9}',
    ])
  })

  it('send only places and ids it can read', () => {
    const { fetch } = fakeFetch(() => json({}))
    expect(() => curatorApi.activity('../me', 20, { origin, fetch })).toThrow('That isn\'t a place in Activity.')
    expect(() => curatorApi.seen('1-upload-0', { origin, fetch })).toThrow('That isn\'t a place in Activity.')
    expect(() => readingModeApi.draw([1.5], null, { origin, fetch })).toThrow('That isn\'t an id.')
    expect(() => readingModeApi.writeReading(7, 'x', 0, { origin, fetch })).toThrow('That isn\'t an id.')
  })
})

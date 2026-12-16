import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { maxBodyBytes } from '../../src/server/app.js'
import { defineRoute, type Method } from '../../src/server/routes/define-route.js'
import { appWith, ownOrigin, ownWrite } from './helpers.js'

const writeMethods: Method[] = ['POST', 'PUT', 'PATCH', 'DELETE']

let calls = 0
const app = appWith([
  ...writeMethods.map((method) =>
    defineRoute({
      method,
      path: '/api/test/echo',
      caller: 'visitor',
      input: z.object({ word: z.string().max(2000) }),
      handler: ({ input }) => {
        calls += 1
        return { word: input.word }
      },
    }),
  ),
  defineRoute({ method: 'POST', path: '/api/test/curators', caller: 'curator', handler: () => ({ ok: true }) }),
])

function write(method: Method, headers: Record<string, string>, body: string = JSON.stringify({ word: 'red' })) {
  return app.request('/api/test/echo', { method, headers, body })
}

describe.each(writeMethods)('a %s', (method) => {
  it('from BI itself, as JSON, goes through', async () => {
    const response = await write(method, ownWrite())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ word: 'red' })
  })

  it('from a browser that sends no Sec-Fetch-Site goes through on Origin alone', async () => {
    const response = await write(method, { Origin: ownOrigin, 'Content-Type': 'application/json' })
    expect(response.status).toBe(200)
  })

  it('accepts JSON with a charset', async () => {
    const response = await write(method, ownWrite({ 'Content-Type': 'application/json; charset=utf-8' }))
    expect(response.status).toBe(200)
  })

  const refusedOrigins: Array<[string, Record<string, string>]> = [
    ['from another site', ownWrite({ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' })],
    ['from another site that claims to be BI', ownWrite({ 'Sec-Fetch-Site': 'cross-site' })],
    ['from another address under the same domain', ownWrite({ 'Sec-Fetch-Site': 'same-site' })],
    ['typed into the address bar', ownWrite({ 'Sec-Fetch-Site': 'none' })],
    ['with another origin', ownWrite({ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'same-origin' })],
    ['with BI over plain http', ownWrite({ Origin: 'http://bi.test' })],
    ['with no origin', { 'Content-Type': 'application/json' }],
    ['with the origin "null"', ownWrite({ Origin: 'null' })],
  ]

  it.each(refusedOrigins)('%s is refused before the route runs', async (_case, headers) => {
    const before = calls
    const response = await write(method, headers)
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'This request has to come from Borrowed Instruction itself.' })
    expect(calls).toBe(before)
  })

  const notJson: Array<[string, Record<string, string>]> = [
    ['a plain form', ownWrite({ 'Content-Type': 'application/x-www-form-urlencoded' })],
    ['a file form', ownWrite({ 'Content-Type': 'multipart/form-data; boundary=x' })],
    ['plain text', ownWrite({ 'Content-Type': 'text/plain' })],
    ['a link ping', ownWrite({ 'Content-Type': 'text/ping' })],
    ['JSON-like but not JSON', ownWrite({ 'Content-Type': 'application/json-patch+json' })],
    ['no content type', { Origin: ownOrigin, 'Sec-Fetch-Site': 'same-origin' }],
  ]

  it.each(notJson)('sent as %s is refused, even from BI', async (_case, headers) => {
    const before = calls
    const response = await write(method, headers)
    expect(response.status).toBe(415)
    expect(calls).toBe(before)
  })

  it('that is not valid JSON is refused', async () => {
    const response = await write(method, ownWrite(), '{"word": ')
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'The request is not valid JSON.' })
  })

  it("that doesn't match the route's input is refused", async () => {
    const response = await write(method, ownWrite(), JSON.stringify({ word: 3 }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'The request is not valid.' })
  })

  it('that is too large is refused', async () => {
    const body = JSON.stringify({ word: 'a'.repeat(maxBodyBytes) })
    const response = await write(method, ownWrite(), body)
    expect(response.status).toBe(413)
  })
})

describe('the order of the checks', () => {
  it('refuses a write from another site before checking who is calling', async () => {
    const response = await app.request('/api/test/curators', {
      method: 'POST',
      headers: ownWrite({ Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' }),
      body: '{}',
    })
    expect(response.status).toBe(403)
  })
})

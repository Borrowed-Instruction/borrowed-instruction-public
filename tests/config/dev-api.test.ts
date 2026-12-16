// npm run dev's API (vite.dev-api.ts): the development server only, never a build, and requests
// and answers passed on unchanged.
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { devApi, maxDevBody, sendResponse, toRequest } from '../../vite.dev-api.js'

function nodeRequest(method: string, url: string, headers: Record<string, string | string[]>, body = ''): IncomingMessage {
  const stream = Readable.from(body === '' ? [] : [Buffer.from(body)]) as unknown as IncomingMessage
  Object.assign(stream, { method, url, headers })
  return stream
}

describe('the development server\'s API', () => {
  it('is only ever part of the development server', () => {
    expect(devApi().apply).toBe('serve')
  })

  it('passes a request on with its headers and body', async () => {
    const get = await toRequest(nodeRequest('GET', '/api/home?x=1', { host: 'localhost:5173', accept: 'application/json' }))
    expect(get.url).toBe('http://localhost:5173/api/home?x=1')
    expect(get.headers.get('accept')).toBe('application/json')

    const post = await toRequest(nodeRequest('POST', '/api/auth/sign-in', { host: 'localhost:5173', 'content-type': 'application/json' }, '{"a":1}'))
    expect(post.method).toBe('POST')
    expect(await post.text()).toBe('{"a":1}')
  })

  it('refuses a body larger than the API takes', async () => {
    const big = 'x'.repeat(maxDevBody + 1)
    await expect(toRequest(nodeRequest('POST', '/api/x', { host: 'localhost' }, big))).rejects.toThrow('larger')
  })

  it('writes the answer back with every cookie', async () => {
    const headers: Record<string, string | string[]> = {}
    let ended: Buffer | undefined
    const res = {
      statusCode: 0,
      setHeader(name: string, value: string | string[]) {
        headers[name] = value
      },
      end(body: Buffer) {
        ended = body
      },
    } as unknown as ServerResponse
    const answer = new Response('{"ok":true}', { status: 201, headers: { 'content-type': 'application/json' } })
    answer.headers.append('set-cookie', 'a=1; Path=/')
    answer.headers.append('set-cookie', 'b=2; Path=/')
    await sendResponse(answer, res)
    expect(res.statusCode).toBe(201)
    expect(headers['content-type']).toBe('application/json')
    expect(headers['set-cookie']).toEqual(['a=1; Path=/', 'b=2; Path=/'])
    expect(ended?.toString()).toBe('{"ok":true}')
  })
})

import { describe, expect, it } from 'vitest'
import { apiHeaders } from '../../src/server/app.js'
import { routes } from '../../src/server/routes/index.js'
import { appWith, ownWrite } from './helpers.js'

const app = appWith(routes)

function expectApiHeaders(response: Response) {
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(response.headers.get('content-security-policy')).toBe(
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )
  expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/)
  expect(response.headers.get('access-control-allow-origin')).toBeNull()
}

describe('GET /api/health', () => {
  it('answers ok, as JSON, with the security headers', async () => {
    const response = await app.request('/api/health')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(await response.json()).toEqual({ status: 'ok' })
    expectApiHeaders(response)
  })

  it('sets exactly the headers the test checks', () => {
    expect(Object.keys(apiHeaders).sort()).toEqual([
      'Cache-Control',
      'Content-Security-Policy',
      'Cross-Origin-Resource-Policy',
      'Referrer-Policy',
      'X-Content-Type-Options',
    ])
  })

  it('gives each request its own id', async () => {
    const first = await app.request('/api/health')
    const second = await app.request('/api/health')
    expect(first.headers.get('x-request-id')).not.toBe(second.headers.get('x-request-id'))
  })
})

describe('anything not in the route table', () => {
  const misses: Array<[string, string]> = [
    ['GET', '/api/nothing-here'],
    ['GET', '/api'],
    ['GET', '/api/health/'],
    ['GET', '/api/HEALTH'],
    ['POST', '/api/health'],
    ['DELETE', '/api/health'],
    ['OPTIONS', '/api/health'],
  ]

  it.each(misses)('%s %s answers "not found", with the security headers', async (method, path) => {
    const init: RequestInit = { method, headers: ownWrite() }
    if (method === 'POST') init.body = '{}'
    const response = await app.request(path, init)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Not found.' })
    expectApiHeaders(response)
  })
})

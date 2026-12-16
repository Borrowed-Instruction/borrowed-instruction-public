// The read routes' pieces that need no database: how a search's terms are read, the forms each term
// may match, and which links are ever sent. The routes themselves are tested against the local
// Supabase, in tests/db/read-routes.test.ts.
import { describe, expect, it } from 'vitest'
import { webLink } from '../../src/server/data/library.js'
import { articlesInput, fieldInput, pictureParams, searchQuery, searchTerms } from '../../src/shared/library.js'
import { searchForms } from '../../src/shared/normaliser.js'

describe('a search\'s terms', () => {
  it('are split at "/", trimmed, single-spaced, lowercase and without repeats, in the order typed', () => {
    expect(searchTerms('  Bedroom /  RED   wall/ / bedroom ')).toEqual(['bedroom', 'red wall'])
    expect(searchTerms('/')).toEqual([])
  })

  it('go in the query string in alphabetical order, so one search shares one cached answer', () => {
    expect(searchQuery(['red wall', 'bedroom', 'bedroom'])).toBe('bedroom/red wall')
  })

  it('are one to five labels, each at most 100 characters, with no control characters', () => {
    expect(fieldInput.safeParse({ q: 'a/b/c/d/e' }).success).toBe(true)
    expect(fieldInput.safeParse({ q: 'a/b/c/d/e/f' }).success).toBe(false)
    expect(fieldInput.safeParse({ q: ' / ' }).success).toBe(false)
    expect(fieldInput.safeParse({ q: 'x'.repeat(100) }).success).toBe(true)
    expect(fieldInput.safeParse({ q: 'x'.repeat(101) }).success).toBe(false)
    expect(fieldInput.safeParse({ q: 'red​' }).success).toBe(false)
    expect(fieldInput.safeParse({ q: 'red', after: '12' }).data).toEqual({ q: ['red'], after: 12 })
  })

  it('take ids of 1 to 15 digits, never a leading zero, a sign or a point', () => {
    for (const id of ['1', '42', '999999999999999']) expect(pictureParams.safeParse({ id }).success).toBe(true)
    for (const id of ['0', '01', '-1', '+1', '1.0', '1e3', '1234567890123456', ' 1']) {
      expect(pictureParams.safeParse({ id }).success, id).toBe(false)
    }
    expect(articlesInput.safeParse({}).success).toBe(true)
  })
})

describe('the forms a search term may match', () => {
  it('come as typed first, then as the normaliser would correct them', () => {
    expect(searchForms('sofa')).toEqual(['sofa', 'soft'])
    expect(searchForms('bedrooms')).toEqual(['bedroom'])
    expect(searchForms('running')).toEqual(['running', 'run'])
    expect(searchForms('')).toEqual([])
  })
})

describe('a picture\'s link', () => {
  it.each([
    ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['http://example.com', 'http://example.com'],
    ['javascript:alert(1)', null],
    ['data:text/html,hi', null],
    ['ftp://example.com', null],
    ['example.com', null],
    [null, null],
  ])('%j is sent as %j', (value, expected) => {
    expect(webLink(value)).toBe(expected)
  })
})

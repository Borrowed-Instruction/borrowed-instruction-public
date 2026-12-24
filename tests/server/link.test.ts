// A picture's source link (src/shared/link.ts): a web address, with https:// added when it's left
// off. The database keeps the same rule (tests/db/picture-details.test.ts).
import { describe, expect, it } from 'vitest'
import { searchProblem, searchTerms } from '../../src/shared/library.js'
import { typedHandle } from '../../src/shared/account.js'
import { linkMessages, readLink } from '../../src/shared/link.js'
import { labelToAdd, savable } from '../../src/shared/uploads.js'

describe('a source link', () => {
  it('is taken as a web address, with https:// added when it\'s left off', () => {
    for (const [typed, saved] of [
      ['https://example.com/a?b=c#d', 'https://example.com/a?b=c#d'],
      [' HTTP://Example.com ', 'HTTP://Example.com'],
      ['example.com', 'https://example.com'],
      ['www.example.com/room', 'https://www.example.com/room'],
      ['example.com:8080/x', 'https://example.com:8080/x'],
      ['https://münchen.de/a%20b', 'https://münchen.de/a%20b'],
    ]) {
      expect(readLink(typed!), typed).toEqual({ link: saved })
    }
  })

  it('is refused for anything else', () => {
    for (const typed of [
      'asdf', 'my holiday photos', 'example.org/page, seen in 2019', 'https://exa mple.com', 'https://example.com/a b',
      'javascript:alert(1)', 'javascript://example.com/x', 'data:text/html,x', 'ftp://example.com', 'mailto:a@example.com',
      'ada@example.com', 'https://ada:pw@example.com', '//example.com', 'http:example.com', 'https://', 'localhost',
      'https://.com', 'example.com:port',
    ]) {
      expect(readLink(typed), typed).toEqual({ problem: linkMessages.notWeb })
    }
  })

  it('is refused when it\'s too long, the https:// counted', () => {
    expect(readLink(`example.com/${'a'.repeat(1979)}`)).toHaveProperty('link')
    expect(readLink(`example.com/${'a'.repeat(1981)}`)).toEqual({ problem: linkMessages.tooLong })
  })
})

describe('a search that can\'t be sent', () => {
  const why = (q: string) => searchProblem(searchTerms(q))

  it('says which limit it passed', () => {
    expect(why('one / two / three / four / five')).toBeNull()
    expect(why('one / two / three / four / five / six')).toBe('A search holds one to five labels.')
    expect(why('a'.repeat(101))).toBe('A label in a search is at most 100 characters.')
    expect(why('bad\u200bword')).toBe('There\'s a hidden character in that search. Type it again.')
  })
})

describe('a very long username', () => {
  it('is refused in BI\'s words', () => {
    expect(typedHandle.safeParse('a'.repeat(70)).error?.issues[0]?.message).toBe('A username is 3 to 24 letters and digits, starting with a letter.')
  })
})

describe('what the database would refuse', () => {
  it('is refused before it gets there', () => {
    expect(savable('a\u0085b')).toBe(false)
    expect(labelToAdd(`a${' '.repeat(300)}b`)).toEqual({ problem: expect.stringContaining('is too long for a label.') })
  })
})

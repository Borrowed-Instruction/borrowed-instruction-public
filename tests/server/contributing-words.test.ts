// Contributing on a picture (pull request 21): how a reading and a reason are kept as plain text, and
// how a limit says when to try again, and the words each database refusal gets. The routes' own tests, against the database, are in
// tests/db/contributing-routes.test.ts.
import { describe, expect, it } from 'vitest'
import { ApiError } from '../../src/server/errors.js'
import { inWords, tryAgainIn } from '../../src/server/routes/contributing.js'
import { readingMaxChars, readingToSave, reasonMaxChars, reasonToSave } from '../../src/shared/contributing.js'

describe('a reading as it is saved', () => {
  it('keeps line breaks, drops spaces at the ends, and keeps at most one blank line', () => {
    expect(readingToSave('  First line.  \r\nSecond\tline.\r\n\r\n\r\n\r\nLast.  ')).toEqual({ text: 'First line.\nSecond line.\n\nLast.' })
  })

  it('keeps what looks like code as text', () => {
    expect(readingToSave('<img src=x onerror=alert(1)>')).toEqual({ text: '<img src=x onerror=alert(1)>' })
  })

  it('refuses nothing written, control characters and half a character', () => {
    expect(readingToSave(' \n\t ')).toEqual({ problem: 'Write something first.' })
    expect(readingToSave('a\u0007b')).toEqual({ problem: 'It can\'t contain control characters.' })
    expect(readingToSave('a\u0085b')).toEqual({ problem: 'It can\'t contain control characters.' })
    expect(readingToSave('a\ud800b')).toEqual({ problem: 'There\'s a broken character in it. Type it again.' })
  })

  it('counts characters, not code units, against the longest reading', () => {
    expect(readingToSave('🙂'.repeat(readingMaxChars))).toEqual({ text: '🙂'.repeat(readingMaxChars) })
    expect(readingToSave('x'.repeat(readingMaxChars + 1))).toEqual({ problem: 'That\'s longer than 1,000 characters.' })
  })
})

describe('a reason as it is saved', () => {
  it('has its own, shorter limit', () => {
    expect(reasonToSave('x'.repeat(reasonMaxChars))).toEqual({ text: 'x'.repeat(reasonMaxChars) })
    expect(reasonToSave('x'.repeat(reasonMaxChars + 1))).toEqual({ problem: 'That\'s longer than 300 characters.' })
    expect(reasonToSave('')).toEqual({ problem: 'Write a reason first.' })
  })
})

describe('when to try again', () => {
  const now = Date.parse('2026-12-07T10:00:00Z')

  it('says it in minutes, then hours', () => {
    expect(tryAgainIn('2026-12-07T10:00:20Z', now)).toBe('Try again in a minute.')
    expect(tryAgainIn('2026-12-07T09:59:00Z', now)).toBe('Try again in a minute.')
    expect(tryAgainIn('2026-12-07T10:25:00Z', now)).toBe('Try again in 25 minutes.')
    expect(tryAgainIn('2026-12-07T11:00:00Z', now)).toBe('Try again in an hour.')
    expect(tryAgainIn('2026-12-08T00:00:00Z', now)).toBe('Try again in 14 hours.')
  })

  it('says later when the database gave no time', () => {
    expect(tryAgainIn(undefined, now)).toBe('Try again later.')
    expect(tryAgainIn('soon', now)).toBe('Try again later.')
  })
})

describe('a database refusal in words', () => {
  const refusedWith = async (code: string, detail?: string) => {
    try {
      await inWords('Too many.', () => Promise.reject(Object.assign(new Error('Its own words, never passed on.'), { code, detail })))
    } catch (error) {
      return error
    }
    throw new Error('It wasn\'t refused.')
  }
  const answer = (error: unknown) => (error instanceof ApiError ? { status: error.status, message: error.message } : error)

  it('answers each refusal with its own words, never the database\'s', async () => {
    expect(answer(await refusedWith('42501'))).toEqual({ status: 403, message: 'You can\'t do that right now.' })
    expect(answer(await refusedWith('23503'))).toEqual({ status: 404, message: 'That isn\'t there any more.' })
    expect(answer(await refusedWith('23505'))).toEqual({ status: 409, message: 'That\'s done already.' })
    expect(answer(await refusedWith('23514'))).toEqual({ status: 400, message: 'That can\'t be saved as it is.' })
    expect(answer(await refusedWith('BI429', 'not a time'))).toEqual({ status: 429, message: 'Too many. Try again later.' })
  })

  it('asks for another try when someone else\'s change met this one', async () => {
    for (const code of ['40P01', '40001']) {
      expect(answer(await refusedWith(code))).toEqual({ status: 409, message: 'Something else changed it at the same moment. Try again.' })
    }
  })

  it('passes anything else on as it is, for a 500', async () => {
    const error = await refusedWith('XX000')
    expect(error).not.toBeInstanceOf(ApiError)
    expect((error as Error).message).toBe('Its own words, never passed on.')
  })
})

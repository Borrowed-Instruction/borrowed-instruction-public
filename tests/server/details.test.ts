// What changing a picture's details takes (pull request 26): only the fields sent, each a value or
// unknown, a link that's a web address or none, and what's wrong said in words. The route and the
// database are tested against the local database (tests/db).
import { describe, expect, it } from 'vitest'
import { flagInput } from '../../src/shared/contributing.js'
import { detailMessages, detailsToSave, editDetailsInput } from '../../src/shared/details.js'
import { yearMessages } from '../../src/shared/year.js'

const checked = (input: unknown) => detailsToSave(editDetailsInput.parse(input))

describe('a change to a picture\'s details', () => {
  it('leaves what isn\'t sent as it is', () => {
    expect(checked({})).toEqual({
      change: { title: null, creator: null, year: null, location: null, link: null, unknown: [], removeLink: false },
    })
  })

  it('trims each value, and marks a field unknown or takes a link off', () => {
    expect(checked({ title: { value: '  A room ' }, year: { unknown: true }, link: { none: true } })).toEqual({
      change: { title: 'A room', creator: null, year: null, location: null, link: null, unknown: ['year'], removeLink: true },
    })
    expect(checked({ link: { value: ' HTTPS://example.com/a%20b ' } })).toMatchObject({ change: { link: 'HTTPS://example.com/a%20b' } })
    expect(checked({ link: { value: 'www.example.com' } })).toMatchObject({ change: { link: 'https://www.example.com' } })
  })

  it('counts characters, not their halves', () => {
    expect(checked({ title: { value: '🎞'.repeat(300) } })).toHaveProperty('change')
    expect(checked({ title: { value: '🎞'.repeat(301) } })).toMatchObject({ field: 'title' })
  })

  it('takes a year in one of its forms, tidied, and says what\'s wrong with anything else', () => {
    expect(checked({ year: { value: ' circa 1920 ' } })).toMatchObject({ change: { year: 'c. 1920' } })
    expect(checked({ year: { value: 'asdfgh' } })).toEqual({ problem: yearMessages.notAYear, field: 'year' })
    expect(checked({ year: { value: '9999' } })).toEqual({ problem: yearMessages.future, field: 'year' })
    expect(checked({ year: { value: '1'.repeat(61) } })).toEqual({ problem: detailMessages.yearTooLong, field: 'year' })
  })

  it('refuses what the database wouldn\'t keep, naming the field', () => {
    for (const [input, field] of [
      [{ title: { value: '' } }, 'title'],
      [{ creator: { value: 'a\tb' } }, 'creator'],
      [{ location: { value: 'x\uD800' } }, 'location'],
      [{ link: { value: '' } }, 'link'],
      [{ link: { value: 'ftp://example.com' } }, 'link'],
      [{ link: { value: '//example.com' } }, 'link'],
      [{ link: { value: 'https://exa mple.com' } }, 'link'],
    ] as const) {
      expect(checked(input), JSON.stringify(input)).toMatchObject({ field })
    }
  })

  it('takes nothing else', () => {
    for (const input of [{ labels: [] }, { title: 'x' }, { title: { value: 'x', unknown: true } }, { link: { unknown: true } }]) {
      expect(editDetailsInput.safeParse(input).success, JSON.stringify(input)).toBe(false)
    }
  })
})

describe('a flag', () => {
  it('names at most one thing on the picture', () => {
    const flag = { picture: 1, reason: 'Wrong.' }
    for (const one of [{}, { label: 2 }, { reading: 2 }, { edit: 2 }]) {
      expect(flagInput.safeParse({ ...flag, ...one }).success).toBe(true)
    }
    for (const two of [{ label: 2, reading: 3 }, { reading: 3, edit: 4 }, { label: 2, edit: 4 }]) {
      expect(flagInput.safeParse({ ...flag, ...two }).success).toBe(false)
    }
  })
})

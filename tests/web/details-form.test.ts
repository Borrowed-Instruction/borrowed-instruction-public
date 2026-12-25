// The "Edit details" form (src/web/screens/focus/details-form.ts): only the fields that changed are
// sent, and an emptied one is sent as unknown.
import { describe, expect, it } from 'vitest'
import { detailsToSave, editDetailsInput, type PictureCaption } from '../../src/shared/details'
import { yearMessages } from '../../src/shared/year'
import { linkMessages } from '../../src/shared/link'
import { boxProblem, oneLine, tidied, wrongBox } from '../../src/web/screens/caption-rows'
import { changesIn, draftOf, hasChanges, type DetailsDraft } from '../../src/web/screens/focus/details-form'

const details: PictureCaption = {
  title: 'A room',
  creator: null,
  year: '1987',
  location: null,
  unknown: ['creator'],
  link: 'https://example.com/room',
}

const changed = (change: Partial<DetailsDraft>) => changesIn({ ...draftOf(details), ...change }, details)

describe('the Edit details form', () => {
  it('opens with what the picture says, the word Unknown where nobody knows, and nothing to save', () => {
    expect(draftOf(details)).toEqual({ title: 'A room', creator: 'Unknown', year: '1987', location: 'Unknown', link: 'https://example.com/room' })
    expect(changed({})).toEqual({})
    expect(hasChanges(changed({}))).toBe(false)
    // Spaces around what's there already change nothing.
    expect(changed({ title: ' A room ', link: ' https://example.com/room ' })).toEqual({})
  })

  it('sends only the fields that changed', () => {
    expect(changed({ year: '1988' })).toEqual({ year: { value: '1988' } })
    expect(changed({ location: 'Leeds', link: '' })).toEqual({ location: { value: 'Leeds' }, link: { none: true } })
    expect(changed({ creator: 'Ada' })).toEqual({ creator: { value: 'Ada' } })
  })

  it('sends a field emptied, or given the word Unknown, as unknown', () => {
    for (const year of ['', '  ', 'Unknown', 'unknown ']) expect(changed({ year })).toEqual({ year: { unknown: true } })
    expect(detailsToSave(editDetailsInput.parse(changed({ title: '' })))).toMatchObject({ change: { title: null, unknown: ['title'] } })
  })

  it('leaves a field nobody knows alone, however it\'s left blank', () => {
    for (const creator of ['', 'Unknown', ' UNKNOWN ']) expect(changed({ creator })).toEqual({})
  })

  it('leaves alone a value saved as the word itself, until it\'s touched', () => {
    const said = { ...details, title: 'unknown' }
    expect(changesIn(draftOf(said), said)).toEqual({})
    expect(changesIn({ ...draftOf(said), title: '' }, said)).toEqual({ title: { unknown: true } })
  })
})

describe('the Year box, as both drawers show it', () => {
  const year = (typed: string, saved?: string) => boxProblem('year', typed, saved)

  it('says what\'s wrong with a year, and nothing for a blank, Unknown or a year as saved before', () => {
    expect(year('asdfgh')).toBe(yearMessages.notAYear)
    expect(year('9999')).toBe(yearMessages.future)
    for (const typed of ['', '  ', 'Unknown', '1987', 'circa 1920']) expect(year(typed), typed).toBeNull()
    // Saved before the rule: it stays, until it's changed.
    expect(year('some time ago', 'some time ago')).toBeNull()
    expect(year('some time back', 'some time ago')).toBe(yearMessages.notAYear)
  })

  it('tidies what was typed, and leaves what it can\'t', () => {
    expect(tidied('year', 'circa 1920')).toBe('c. 1920')
    expect(tidied('year', '1970-75')).toBe('1970–1975')
    for (const typed of ['', 'Unknown', 'asdfgh']) expect(tidied('year', typed), typed).toBe(typed)
    expect(tidied('year', 'circa 1920', 'circa 1920')).toBe('circa 1920')
  })
})

describe('the other boxes', () => {
  it('say a text is too long, in characters, and never cut it', () => {
    for (const box of ['title', 'creator', 'location'] as const) {
      expect(boxProblem(box, '🎞'.repeat(300))).toBeNull()
      expect(boxProblem(box, '🎞'.repeat(301))).toBe('Keep this to 300 characters or fewer.')
    }
    expect(boxProblem('year', '1'.repeat(61))).toBe('Keep this to 60 characters or fewer.')
  })

  it('say a link isn\'t a web address, and add https:// to one that is', () => {
    expect(boxProblem('link', 'my holiday photos')).toBe(linkMessages.notWeb)
    expect(boxProblem('link', 'Unknown')).toBe(linkMessages.notWeb)
    for (const typed of ['', 'example.com', 'https://example.com/a']) expect(boxProblem('link', typed), typed).toBeNull()
    // Saved before the rule: it stays, until it's changed.
    expect(boxProblem('link', 'seen in 2019', 'seen in 2019')).toBeNull()
    expect(tidied('link', 'example.com')).toBe('https://example.com')
    expect(tidied('link', 'asdf')).toBe('asdf')
    expect(tidied('link', 'example.com', 'example.com')).toBe('example.com')
    expect(tidied('title', ' A room ')).toBe(' A room ')
  })

  it('keep what\'s pasted to one line', () => {
    expect(oneLine('two\twords\r\nand more')).toBe('two words and more')
    expect(oneLine('a\u0085b \uD83D c 🎞')).toBe('a b  c 🎞')
  })

  it('name the first one with something wrong', () => {
    const blank = { title: '', creator: '', year: '', location: '', link: '' }
    expect(wrongBox(blank)).toBeNull()
    expect(wrongBox({ ...blank, link: 'asdf' })).toBe('link')
    expect(wrongBox({ ...blank, creator: 'x'.repeat(301), link: 'asdf' })).toBe('creator')
    expect(wrongBox({ ...blank, link: 'asdf' }, { link: 'asdf' })).toBeNull()
  })
})

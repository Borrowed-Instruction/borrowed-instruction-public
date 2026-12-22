// The "Edit details" form (src/web/screens/focus/details-form.ts): only the fields that changed are
// sent, and an emptied one is refused in words rather than left as it was.
import { describe, expect, it } from 'vitest'
import { detailsToSave, editDetailsInput, type PictureCaption } from '../../src/shared/details'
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
  it('opens with what the picture says, and nothing to save', () => {
    expect(draftOf(details)).toEqual({ title: 'A room', creator: '', year: '1987', location: '', link: 'https://example.com/room', unknown: ['creator'] })
    expect(changed({})).toEqual({})
    expect(hasChanges(changed({}))).toBe(false)
    // Spaces around what's there already change nothing.
    expect(changed({ title: ' A room ', link: ' https://example.com/room ' })).toEqual({})
  })

  it('sends only the fields that changed', () => {
    expect(changed({ year: '1988' })).toEqual({ year: { value: '1988' } })
    expect(changed({ location: 'Leeds', link: '' })).toEqual({ location: { value: 'Leeds' }, link: { none: true } })
    expect(changed({ year: '', unknown: ['creator', 'year'] })).toEqual({ year: { unknown: true } })
    expect(changed({ creator: 'Ada', unknown: [] })).toEqual({ creator: { value: 'Ada' } })
  })

  it('sends an emptied field empty, so it\'s refused in words', () => {
    for (const change of [changed({ title: '  ' }), changed({ unknown: [] })]) {
      expect(hasChanges(change)).toBe(true)
      expect(detailsToSave(editDetailsInput.parse(change))).toMatchObject({
        problem: 'Give the title, creator, year and location, or mark each unknown.',
      })
    }
  })
})

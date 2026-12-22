// The three-word limit on labels (pull request 26): how words are counted, and what a label's box
// takes as it's typed or pasted. The API's own check is in shared-uploads.test.ts.
import { describe, expect, it } from 'vitest'
import { labelBoxChange, labelIsTooLong, labelWords } from '../../src/shared/labels.js'

describe('counting a label\'s words', () => {
  it('splits at spaces, underscores and dashes, and leaves out punctuation and brackets', () => {
    expect(labelWords('  Red   dress! ')).toEqual(['Red', 'dress'])
    expect(labelWords('well-known red_door — ajar')).toEqual(['well', 'known', 'red', 'door', 'ajar'])
    expect(labelWords('d\'Orsay museum (west wing), 1920s')).toEqual(['d\'Orsay', 'museum', '1920s'])
    expect(labelWords('- \' !! ()')).toEqual([])
  })

  it('keeps the curly apostrophe phones type inside its word', () => {
    expect(labelWords('women’s red dress')).toEqual(['women\'s', 'red', 'dress'])
    expect(labelIsTooLong('women’s red dress')).toBe(false)
    expect(labelWords('rock ’n’ roll')).toEqual(['rock', 'n', 'roll'])
    expect(labelWords('‘red’ dress')).toEqual(['red', 'dress'])
  })

  it('limits writing without spaces to twelve characters', () => {
    expect(labelIsTooLong('一二三四五六七八九十甲乙')).toBe(false)
    expect(labelIsTooLong('一二三四五六七八九十甲乙丙')).toBe(true)
    expect(labelIsTooLong('internationalisation')).toBe(false)
    expect(labelIsTooLong('한 두 세 네')).toBe(true)
  })
})

// Types a phrase one character at a time, as the box would see it.
function typed(phrase: string): { value: string; refusals: number } {
  let value = ''
  let refusals = 0
  for (const character of phrase) {
    const change = labelBoxChange(value, value + character)
    value = change.value
    if (change.refused) refusals += 1
  }
  return { value, refusals }
}

describe('a label\'s box', () => {
  it('takes three words and nothing after them that would start a fourth', () => {
    expect(typed('a red dress')).toEqual({ value: 'a red dress', refusals: 0 })
    expect(labelBoxChange('a red dress', 'a red dress ')).toEqual({ value: 'a red dress', refused: true })
    expect(labelBoxChange('a red dress', 'a red dress_')).toEqual({ value: 'a red dress', refused: true })
    expect(labelBoxChange('a red dress', 'a red dress-')).toEqual({ value: 'a red dress', refused: true })
    expect(typed('a red dress code').value).toBe('a red dresscode')
  })

  it('refuses a fourth word typed into the middle', () => {
    expect(labelBoxChange('a red dresscode', 'a red dress code')).toEqual({ value: 'a red dresscode', refused: true })
  })

  it('refuses a pasted phrase of more than three words whole, cutting nothing', () => {
    expect(labelBoxChange('', 'a very red dress')).toEqual({ value: '', refused: true })
    expect(labelBoxChange('red ', 'red dress on the floor')).toEqual({ value: 'red ', refused: true })
  })

  it('takes a paste of three words with a space after it, without the space', () => {
    expect(labelBoxChange('', 'a red dress ')).toEqual({ value: 'a red dress', refused: false })
  })

  it('lets words be deleted and changed', () => {
    expect(labelBoxChange('a red dress', 'a red ')).toEqual({ value: 'a red ', refused: false })
    expect(labelBoxChange('a red dress', 'a red dres')).toEqual({ value: 'a red dres', refused: false })
    expect(labelBoxChange('a red dress', 'a red hat')).toEqual({ value: 'a red hat', refused: false })
    expect(labelBoxChange('a red dress', '')).toEqual({ value: '', refused: false })
  })

  it('stops writing without spaces at twelve characters', () => {
    expect(typed('一二三四五六七八九十甲乙丙').value).toBe('一二三四五六七八九十甲乙')
  })
})

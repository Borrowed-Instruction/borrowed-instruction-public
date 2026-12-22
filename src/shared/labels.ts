// A label is three words at most (pull request 26; Sahor, 2026-12-21), wherever one is given: on an
// opened picture, in Reading Mode and with an upload. The box stops a fourth word as it's typed; the
// API checks again, and the database has a backstop (private.label_is_short).
//
// Words are what spaces, underscores and dashes separate ("well-known" is two). Punctuation and
// bracketed text don't count, and an apostrophe stays inside its word. Writing without spaces
// (Chinese, Japanese, Korean) is limited to 12 characters instead.
import { plainApostrophes, writtenWithoutSpaces } from './normaliser.js'

export const labelWordLimit = 3
export const labelCharacterLimit = 12

/** What to say when a label is too long (Sahor's words). */
export const labelTooLongMessage = 'Labels should be only three words.'
/** Under a label's box, before anything is typed. */
export const labelHint = 'Up to three words.'

/** The words of a label as typed, as they're counted. */
export function labelWords(typed: string): string[] {
  return plainApostrophes(typed)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .split(' ')
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
}

export function labelIsTooLong(typed: string): boolean {
  if (labelWords(typed).length > labelWordLimit) return true
  const text = typed.trim().replace(/\s+/g, ' ')
  return writtenWithoutSpaces(text) && [...text].length > labelCharacterLimit
}

// What would only start another word: spaces, underscores and dashes.
const separatorsAtTheEnd = /[\s_\p{Pd}]+$/u

/**
 * What a label's box holds after a change from `previous` to `next`, and whether to say why it
 * didn't take it. A space, underscore or dash typed after the third word isn't added. Anything else
 * that would go past the limit, a pasted phrase included, is refused whole: nothing is cut.
 */
export function labelBoxChange(previous: string, next: string): { readonly value: string; readonly refused: boolean } {
  if (labelIsTooLong(next)) return { value: previous, refused: true }
  if (labelWords(next).length < labelWordLimit) return { value: next, refused: false }
  const value = next.replace(separatorsAtTheEnd, '')
  return { value, refused: value === previous && next.length > previous.length }
}

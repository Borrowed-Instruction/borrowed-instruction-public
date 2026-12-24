// A picture's four caption fields as the forms show them, in the prototype's order, with its
// placeholders: in the upload panel and in Edit details. A field left blank is saved as unknown (Sahor,
// 2026-12-24), so there's nothing to mark. And what can be wrong in them and in the link, said under
// the box: nothing typed or pasted is cut short.
import { detailLimits, detailMessages } from '../../shared/details'
import type { CaptionField } from '../../shared/library'
import { readLink } from '../../shared/link'
import { readYear } from '../../shared/year'

/** The boxes of a caption: its four fields, and the link. */
export type CaptionBox = CaptionField | 'link'
export type CaptionValues = Readonly<Record<CaptionBox, string>>

/** What Edit details shows in a field nobody knows, to type over. */
export const unknownWord = 'Unknown'

/** Left blank, or saying Unknown: BI saves the field as unknown. */
export function isUnknown(typed: string): boolean {
  const text = typed.trim().toLowerCase()
  return text === '' || text === unknownWord.toLowerCase()
}

/**
 * What's wrong with what's typed in a box, or null. Blank is fine (so is Unknown, in a caption field),
 * and so is what the picture already says: what was saved before these rules stays.
 */
export function boxProblem(box: CaptionBox, typed: string, saved = ''): string | null {
  const text = typed.trim()
  if (text === saved.trim()) return null
  if (box === 'link') {
    if (text === '') return null
    const link = readLink(text)
    return 'problem' in link ? link.problem : null
  }
  if (isUnknown(text)) return null
  if ([...text].length > detailLimits[box]) return box === 'year' ? detailMessages.yearTooLong : detailMessages.tooLong
  if (box !== 'year') return null
  const year = readYear(text)
  return 'problem' in year ? year.problem : null
}

/**
 * A box's text as it'll be saved ("circa 1920" as "c. 1920", "example.com" with https://), for the box
 * once it's left. Anything that can't be saved, or that the picture already says, stays as typed.
 */
export function tidied(box: CaptionBox, typed: string, saved = ''): string {
  if (typed.trim() === saved.trim() || isUnknown(typed)) return typed
  if (box === 'year') {
    const year = readYear(typed)
    return 'year' in year ? year.year : typed
  }
  if (box === 'link') {
    const link = readLink(typed)
    return 'link' in link ? link.link : typed
  }
  return typed
}

/** What's typed or pasted, kept to one line: a tab or other control character becomes a space, and half a character goes. */
export const oneLine = (typed: string) => typed.replace(/\p{Cc}+/gu, ' ').replace(/\p{Cs}/gu, '')

export const captionRows: ReadonlyArray<{ field: CaptionField; label: string; placeholder: string }> = [
  { field: 'title', label: 'Title', placeholder: 'what the picture is called' },
  { field: 'creator', label: 'Creator', placeholder: 'who made it — artist, photographer or publication' },
  { field: 'year', label: 'Year', placeholder: String(new Date().getFullYear()) },
  { field: 'location', label: 'Location', placeholder: 'where it was taken or found' },
]

/** The first box with something wrong, in the order they're shown, or null. */
export function wrongBox(values: CaptionValues, saved: Partial<CaptionValues> = {}): CaptionBox | null {
  const boxes: CaptionBox[] = [...captionRows.map(({ field }) => field), 'link']
  return boxes.find((box) => boxProblem(box, values[box], saved[box]) !== null) ?? null
}

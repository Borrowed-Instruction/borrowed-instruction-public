// A picture's details, which anyone signed in may change (pull request 26): the title, creator, year
// and location, each given or marked unknown, and an optional link. Every change is kept, and Activity
// shows it. The browser checks first, so people can fix what they typed; the API checks again, and the
// database again.
import { z } from 'zod'
import type { CaptionField, PictureDetails } from './library.js'
import { captionFields, savable } from './uploads.js'

/** The most characters in each field: the columns' own limits. */
export const detailLimits: Readonly<Record<CaptionField, number>> = { title: 300, creator: 300, year: 60, location: 300 }
export const linkLimit = 2000

/** What to say about details that can't be saved, and after they are (placeholders for Justin's words). */
export const detailMessages = {
  empty: 'Give the title, creator, year and location, or mark each unknown.',
  tooLong: 'Keep this to 300 characters or fewer.',
  yearTooLong: 'Keep this to 60 characters or fewer.',
  notWeb: 'The link must start with http:// or https://.',
  linkTooLong: 'That link is too long.',
  unsavable: 'That has a character BI can\'t keep. Remove it and try again.',
  saved: 'Details saved.',
  limit: 'That\'s as many changes as you can save today. Try again tomorrow.',
  failed: 'This couldn\'t be saved. Try again in a moment.',
} as const

// Long enough to say what's wrong with what was typed; the real limits are checked below.
const typed = z.string().max(10_000)
const field = z.union([z.object({ value: typed }).strict(), z.object({ unknown: z.literal(true) }).strict()])
const link = z.union([z.object({ value: typed }).strict(), z.object({ none: z.literal(true) }).strict()])

/** PATCH /api/images/:id: only the fields being changed. Anything left out stays as it is. */
export const editDetailsInput = z
  .object({ title: field.optional(), creator: field.optional(), year: field.optional(), location: field.optional(), link: link.optional() })
  .strict()

export type EditDetailsInput = z.infer<typeof editDetailsInput>

/** A change as the database takes it: null and not in `unknown` (or `removeLink`) means unchanged. */
export type DetailsToSave = {
  readonly title: string | null
  readonly creator: string | null
  readonly year: string | null
  readonly location: string | null
  readonly link: string | null
  readonly unknown: CaptionField[]
  readonly removeLink: boolean
}

/** Whether a link is an http or https address, the only kind that can be saved now. */
function isWebAddress(text: string): boolean {
  if (!/^https?:\/\//i.test(text)) return false
  try {
    new URL(text)
    return true
  } catch {
    return false
  }
}

/** The values as they're saved, trimmed, or what's wrong and with which field. */
export function detailsToSave(
  input: EditDetailsInput,
): { readonly change: DetailsToSave } | { readonly problem: string; readonly field: CaptionField | 'link' } {
  const values: Record<CaptionField, string | null> = { title: null, creator: null, year: null, location: null }
  const unknown: CaptionField[] = []
  for (const name of captionFields) {
    const given = input[name]
    if (given === undefined) continue
    if (!('value' in given)) {
      unknown.push(name)
      continue
    }
    const value = given.value.trim()
    if (value === '') return { problem: detailMessages.empty, field: name }
    if (!savable(value)) return { problem: detailMessages.unsavable, field: name }
    if ([...value].length > detailLimits[name]) {
      return { problem: name === 'year' ? detailMessages.yearTooLong : detailMessages.tooLong, field: name }
    }
    values[name] = value
  }

  let address: string | null = null
  if (input.link !== undefined && 'value' in input.link) {
    address = input.link.value.trim()
    if (!savable(address)) return { problem: detailMessages.unsavable, field: 'link' }
    if ([...address].length > linkLimit) return { problem: detailMessages.linkTooLong, field: 'link' }
    if (!isWebAddress(address)) return { problem: detailMessages.notWeb, field: 'link' }
  }
  const removeLink = input.link !== undefined && !('value' in input.link)
  return { change: { ...values, link: address, unknown, removeLink } }
}

/** A picture's details, as an opened picture shows them. */
export type PictureCaption = Pick<PictureDetails, 'title' | 'creator' | 'year' | 'location' | 'unknown' | 'link'>

/** What changing details answers: the details as everyone will see them. */
export type EditDetailsAnswer = { readonly details: PictureCaption }

export const detailFields = ['title', 'creator', 'year', 'location', 'link'] as const
export type DetailField = (typeof detailFields)[number]

/** One field an edit changed. Null is unknown, or no link. */
export type DetailChange = { readonly field: DetailField; readonly from: string | null; readonly to: string | null }

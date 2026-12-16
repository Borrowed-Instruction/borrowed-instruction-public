// My field (pull request 22): the pictures the signed-in person saved, newest saved first, with their
// own search. What the route takes and answers, for the API and the browser alike. Private: never
// cached, and only ever the caller's own saves.
import { z } from 'zod'
import type { ImageHost } from './images.js'
import { maxLabelLength, maxSearchLabels, searchTerms, type LabelInUse, type Picture } from './library.js'

// An id in a query string: a positive whole number of at most 15 digits, so it stays exact as a JavaScript number.
const idText = z.string().regex(/^[1-9][0-9]{0,14}$/).transform(Number)

const hasControl = /[\p{Cc}\p{Cf}]/u

/**
 * GET /api/me/field: q is a search, as in the field (labels joined by "/"); without it, every saved
 * picture. after is the last picture of the page before.
 */
export const myFieldInput = z.object({
  q: z
    .string()
    .max(maxSearchLabels * (maxLabelLength + 1))
    .transform(searchTerms)
    .refine((terms) => terms.length <= maxSearchLabels, 'One to five labels.')
    .refine((terms) => terms.every((term) => [...term].length <= maxLabelLength && !hasControl.test(term)), 'A label is too long.')
    .optional(),
  after: idText.optional(),
})

/**
 * What My field answers. pictures: the saved pictures carrying every label searched for (all of them
 * without a search), newest saved first. nothing: a term that matches no label in use. choose:
 * initials that match several sentences. There's no "waiting": nobody else sees this field, so a label
 * whose field isn't open yet finds pictures too.
 */
export type MyFieldAnswer =
  | {
      readonly kind: 'pictures'
      readonly imageHost: ImageHost | null
      /** The labels the search found, in the order typed; none without a search. */
      readonly labels: LabelInUse[]
      readonly pictures: Picture[]
      /** The `after` for the next page, or null at the end. */
      readonly next: number | null
    }
  | { readonly kind: 'nothing'; readonly term: string }
  | { readonly kind: 'choose'; readonly term: string; readonly options: LabelInUse[] }

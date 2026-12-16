// Activity (pull request 22): what changed in the library, newest first: pictures uploaded, and labels
// added to pictures afterwards, with who did each. For signed-in people only, never cached. What the
// routes take and answer, for the API and the browser alike.
import { z } from 'zod'
import type { ImageHost } from './images.js'
import type { PictureDetails } from './library.js'

/** Rows in the Activity panel, as in the prototype. */
export const activityPanelSize = 20
/** Rows in one page of the history page. */
export const activityPageSize = 50
/** The count on ≡ stops here. */
export const activityUnseenMost = 99

export const activityKinds = ['upload', 'label'] as const
export type ActivityKind = (typeof activityKinds)[number]

/**
 * A row's place in Activity, as text: when it happened (microseconds since 1970), its kind, and the
 * picture's id (an upload) or the label link's (a label). Rows are ordered by all three, newest first,
 * so a page can start exactly after the last row of the one before.
 */
export type ActivityPlace = { readonly micros: string; readonly kind: ActivityKind; readonly id: number }

const placePattern = /^([0-9]{1,17})-(upload|label)-([1-9][0-9]{0,14})$/

/** A row's place as it goes into an address or a body. */
export function placeText(place: ActivityPlace): string {
  return `${place.micros}-${place.kind}-${place.id}`
}

/** A row's place from its text, or null. */
export function readPlace(text: string): ActivityPlace | null {
  const found = placePattern.exec(text)
  if (found === null) return null
  const [, micros, kind, id] = found
  if (micros === undefined || id === undefined || (kind !== 'upload' && kind !== 'label')) return null
  return { micros, kind, id: Number(id) }
}

const place = z
  .string()
  .max(40)
  .transform((text, context) => {
    const read = readPlace(text)
    if (read === null) {
      context.addIssue({ code: 'custom', message: 'That isn\'t a place in Activity.' })
      return z.NEVER
    }
    return read
  })

/** GET /api/activity: rows before a place (the last row of the page before), and how many. */
export const activityInput = z.object({
  before: place.optional(),
  limit: z
    .enum([String(activityPanelSize), String(activityPageSize)])
    .transform(Number)
    .optional(),
})

/** POST /api/activity/seen: everything up to the newest row shown has been seen. */
export const activitySeenInput = z.object({ until: place }).strict()

export type ActivityItem = {
  /** Its place, for the next page and for marking Activity seen. */
  readonly place: string
  readonly kind: ActivityKind
  readonly picture: PictureDetails
  /** The label added, for a label's row; null for an upload. */
  readonly label: { readonly id: number; readonly text: string } | null
  /** The picture's labels now, A→Z, for an upload's row. */
  readonly labels: string[]
  /** Who did it: their username. */
  readonly by: string
  /** When, as an ISO 8601 time. */
  readonly at: string
  /** The person asking has an open flag on it: the picture (an upload) or the label on it. */
  readonly flagged: boolean
}

export type ActivityAnswer = {
  readonly imageHost: ImageHost | null
  /** Newest first. */
  readonly items: ActivityItem[]
  /** The `before` for the next page, or null at the end. */
  readonly next: string | null
}

export type ActivitySeenAnswer = { readonly seen: true }

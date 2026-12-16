// Reading Mode (pull request 22): two pictures side by side, drawn by the server. What the draw route
// takes and answers, for the API and the browser alike. For signed-in people only, never cached.
import { z } from 'zod'
import type { ImageHost } from './images.js'
import type { LabelInUse, PictureDetails } from './library.js'

/** The most labels a field may hold for a draw: the database's limit too. */
export const drawMostLabels = 10

const idNumber = z.number().int().min(1).max(999_999_999_999_999)

/**
 * POST /api/reading/draw. labels: the field's labels, by id, when Reading Mode was opened in one;
 * none for the whole library. keep: the picture staying on the other side, after a Skip.
 */
export const drawInput = z
  .object({
    labels: z.array(idNumber).max(drawMostLabels).default([]),
    keep: idNumber.optional(),
  })
  .strict()

/** A drawn picture: its whole caption, and its labels, so Write can leave out the ones it has. */
export type DrawnPicture = PictureDetails & { readonly labels: LabelInUse[] }

/**
 * What a draw answers: two pictures, the kept one first after a Skip; none when the library has too
 * few. fromLibrary: a field was asked for and had too few pictures, so these came from the whole
 * library (a draw with no labels is from the library, and says false).
 */
export type DrawAnswer = {
  readonly imageHost: ImageHost | null
  readonly pictures: DrawnPicture[]
  readonly fromLibrary: boolean
}

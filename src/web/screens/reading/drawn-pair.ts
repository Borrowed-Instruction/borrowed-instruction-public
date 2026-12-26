// A pair of pictures Reading Mode drew for someone signed in, kept behind Home between visits (Justin's
// homepage, pull request 27). The server drew it, and the database alone decides what counts as a pair.
import type { DrawnImage } from '../../library'

export type DrawnPair = {
  readonly pictures: readonly DrawnImage[]
  /** When its latest draw was asked for. */
  readonly at: number
}

/** The database takes a draw as proof of a pair for 60 minutes; this leaves ten to write in. */
const freshFor = 50 * 60 * 1000

/** Whether Reading Mode can go on with a pair, or should draw a new one. */
export function pairIsFresh(pair: DrawnPair, now: number): boolean {
  return now - pair.at < freshFor
}

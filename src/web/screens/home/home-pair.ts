// The two pictures behind Home (Justin's homepage, pull request 27), apart from React so they can be
// tested. Signed in: the pair the server drew for Reading Mode, or the last one seen there. Signed out:
// two of the newest at random, picked here and sent nowhere.
import type { LibraryImage } from '../../library'
import type { DrawnPair } from '../reading/drawn-pair'

/** Two different pictures at random, or none when there aren't two to show. */
export function randomPair(images: readonly LibraryImage[], random: () => number): LibraryImage[] {
  const pool = images.filter((im) => im.src !== '')
  if (pool.length < 2) return []
  const first = Math.floor(random() * pool.length)
  const second = (first + 1 + Math.floor(random() * (pool.length - 1))) % pool.length
  return [pool[first], pool[second]]
}

export type HomePairState = {
  readonly account: 'loading' | 'signedOut' | 'signedIn'
  readonly drawn: DrawnPair | null
  /** The draw didn't answer with two pictures, or isn't waited for any more. */
  readonly gaveUp: boolean
  readonly picked: readonly LibraryImage[]
}

/** What's behind Home: nothing until it's known who is looking and their draw has answered, so it never swaps by itself. */
export function shownPair({ account, drawn, gaveUp, picked }: HomePairState): readonly LibraryImage[] {
  if (account === 'loading') return []
  if (account === 'signedOut') return picked
  if (drawn !== null) return drawn.pictures.every((p) => p.image.src !== '') ? drawn.pictures.map((p) => p.image) : []
  return gaveUp ? picked : []
}

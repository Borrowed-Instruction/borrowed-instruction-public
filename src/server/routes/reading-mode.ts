// Reading Mode (pull request 22): the server draws the pictures, and saves each draw for an hour as
// the proof for pairs. A POST, since a draw writes a row. For someone signed in, run as them
// (db.asUser), never cached.
import { drawInput, type DrawAnswer } from '../../shared/reading-mode.js'
import { drawnPictures, drawPair } from '../data/reading-mode.js'
import { ApiError } from '../errors.js'
import { inWords } from './contributing.js'
import { defineRoute } from './define-route.js'

/**
 * Two pictures from the field's labels, or the whole library; or, after a Skip, one new picture beside
 * the kept one. The database's own messages are never passed on.
 */
export const drawRoute = defineRoute({
  method: 'POST',
  path: '/api/reading/draw',
  caller: 'curator',
  input: drawInput,
  handler: async ({ input, db, imageHost }): Promise<DrawAnswer> => {
    let answer: DrawAnswer | null
    try {
      answer = await inWords('That\'s as many draws as you can make for now.', () =>
        db.asUser(async (tx): Promise<DrawAnswer | null> => {
          const drawn = await drawPair(tx, input.labels, input.keep)
          if (drawn === null) return { imageHost, pictures: [], fromLibrary: false }
          const pictures = await drawnPictures(tx, drawn.ids)
          return pictures === null ? null : { imageHost, pictures, fromLibrary: drawn.fromLibrary }
        }),
      )
    } catch (error) {
      // The kept picture wasn't drawn for this person in the hour, or isn't there any more.
      if ((error as { code?: unknown }).code === '22023') throw new ApiError(409, 'That picture can\'t stay. Draw again.')
      throw error
    }
    // A picture went while it was drawn. The draw is kept, so it counts toward the limit (the security
    // review of pull request 22), and the screen draws again.
    if (answer === null) throw new ApiError(409, 'Draw again.')
    return answer
  },
})

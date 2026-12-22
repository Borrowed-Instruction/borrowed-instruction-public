// Contributing on an opened picture (pull request 21): labels, readings, likes, saves, flags, asking
// for a label to come off, changing its details (pull request 26), and deleting your own picture. Every
// route is for someone signed in, runs as them (db.asUser), and is never cached. The database decides
// what each person may do and keeps every limit; these routes check the input, and turn the database's
// refusals into answers.
//
// Your own changes show at once, from each answer, and after a reload from GET /api/me/images/:id.
// Other people see them when the picture's cached answer runs out (a minute); a deletion, a reading's
// Undo and a change to its details also queue clearing it.
import {
  addLabelInput,
  emptyInput,
  flagInput,
  labelOnPictureParams,
  readingInput,
  readingParams,
  readingToSave,
  reasonInput,
  reasonToSave,
  type AddLabelAnswer,
  type DeletedAnswer,
  type FlagAnswer,
  type LikeAnswer,
  type MyPictureAnswer,
  type ReadingAnswer,
  type RemovalAnswer,
  type RestoredAnswer,
  type SaveAnswer,
} from '../../shared/contributing.js'
import { detailMessages, detailsToSave, editDetailsInput, type EditDetailsAnswer } from '../../shared/details.js'
import { pictureParams } from '../../shared/library.js'
import { labelToAdd } from '../../shared/uploads.js'
import {
  addLabel,
  askForRemoval,
  deleteMyLabel,
  deleteMyPicture,
  deleteMyReading,
  editDetails,
  flag,
  myPicture,
  pictureCaption,
  restoreMyReading,
  setLike,
  setSaved,
  writeReading,
} from '../data/contributing.js'
import { ApiError } from '../errors.js'
import { defineRoute } from './define-route.js'

const gone = 'That isn\'t there any more.'

/** When a limit's window ends, in words: the database gives the time, the person's clock may differ. */
export function tryAgainIn(windowEnd: unknown, now = Date.now()): string {
  const end = typeof windowEnd === 'string' ? Date.parse(windowEnd) : Number.NaN
  if (Number.isNaN(end)) return 'Try again later.'
  const minutes = Math.ceil((end - now) / 60_000)
  if (minutes <= 1) return 'Try again in a minute.'
  if (minutes < 60) return `Try again in ${minutes} minutes.`
  const hours = Math.ceil(minutes / 60)
  return hours === 1 ? 'Try again in an hour.' : `Try again in ${hours} hours.`
}

/**
 * Runs a write, turning the database's refusals into answers. Its own messages are never passed on:
 * each refusal gets the words here, and past a limit, when to try again. Exported for its tests.
 */
export async function inWords<T>(overLimit: string, work: () => Promise<T>, tryAgain = tryAgainIn): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ApiError) throw error
    const code = (error as { code?: unknown }).code
    switch (code) {
      case 'BI429':
        throw new ApiError(429, `${overLimit} ${tryAgain((error as { detail?: unknown }).detail)}`.trim())
      case '42501':
        throw new ApiError(403, 'You can\'t do that right now.')
      // The picture went while this was being saved.
      case '23503':
        throw new ApiError(404, gone)
      // Someone, or another tab, did the same at the same moment.
      case '23505':
        throw new ApiError(409, 'That\'s done already.')
      case '22001':
      case '23514':
        throw new ApiError(400, 'That can\'t be saved as it is.')
      // Someone else's change to the same picture met this one (a like as its picture is deleted, say)
      // and Postgres stopped this one. Nothing was saved; trying again works.
      case '40P01':
      case '40001':
        throw new ApiError(409, 'Something else changed it at the same moment. Try again.')
      default:
        throw error
    }
  }
}

/** What the caller has done on a picture: never cached, and only ever their own. */
export const myPictureRoute = defineRoute({
  method: 'GET',
  path: '/api/me/images/:id',
  caller: 'curator',
  params: pictureParams,
  handler: async ({ params, db }): Promise<MyPictureAnswer> => {
    const found = await db.asUser((tx) => myPicture(tx, params.id))
    if (found === null) throw new ApiError(404, 'Not found.')
    return found
  },
})

/** Adds a label to a picture. Says whether it joined an open field, is waiting, or opened one. */
export const addLabelRoute = defineRoute({
  method: 'POST',
  path: '/api/images/:id/labels',
  caller: 'curator',
  params: pictureParams,
  input: addLabelInput,
  handler: async ({ params, input, db }): Promise<AddLabelAnswer> => {
    const typed = labelToAdd(input.text)
    if (typed === null) throw new ApiError(400, 'Type a label first.')
    if ('problem' in typed) throw new ApiError(400, typed.problem)
    return inWords('That\'s as many labels as you can add for now.', () =>
      db.asUser(async (tx) => {
        const added = await addLabel(tx, params.id, typed.label, input.pairedWith)
        if (added.kind === 'gone') throw new ApiError(404, gone)
        if (added.kind === 'refused') throw new ApiError(400, 'That label can\'t be added.')
        return { outcome: added.outcome, label: added.label }
      }),
    )
  },
})

/** Deletes the caller's own label from a picture: also the Undo after adding one. */
export const deleteLabelRoute = defineRoute({
  method: 'DELETE',
  path: '/api/images/:id/labels/:label',
  caller: 'curator',
  params: labelOnPictureParams,
  input: emptyInput,
  handler: async ({ params, db }): Promise<DeletedAnswer> => {
    const deleted = await inWords('That\'s enough deleting for now.', () => db.asUser((tx) => deleteMyLabel(tx, params.id, params.label)))
    if (!deleted) throw new ApiError(404, gone)
    return { deleted: true }
  },
})

/** Asks for someone else's label to come off a picture, with a reason. Sahor and Justin decide. */
export const removalRoute = defineRoute({
  method: 'POST',
  path: '/api/images/:id/labels/:label/removal',
  caller: 'curator',
  params: labelOnPictureParams,
  input: reasonInput,
  handler: async ({ params, input, db }): Promise<RemovalAnswer> => {
    const reason = reasonToSave(input.reason)
    if ('problem' in reason) throw new ApiError(400, reason.problem)
    const asked = await inWords('That\'s as many requests as you can make today.', () =>
      db.asUser((tx) => askForRemoval(tx, params.id, params.label, reason.text)),
    )
    if (asked === 'gone') throw new ApiError(404, gone)
    if (asked === 'mine') throw new ApiError(400, 'That\'s your own label: delete it instead.')
    return { requested: true }
  },
})

/** Leaves a reading on a picture: plain text, line breaks kept. */
export const writeReadingRoute = defineRoute({
  method: 'POST',
  path: '/api/images/:id/readings',
  caller: 'curator',
  params: pictureParams,
  input: readingInput,
  handler: async ({ params, input, db }): Promise<ReadingAnswer> => {
    const text = readingToSave(input.text)
    if ('problem' in text) throw new ApiError(400, text.problem)
    const reading = await inWords('That\'s as many readings as you can leave today.', () =>
      db.asUser((tx) => writeReading(tx, params.id, text.text, input.pairedWith)),
    )
    if (reading === null) throw new ApiError(404, gone)
    return { reading }
  },
})

/** Deletes the caller's own reading. Undo brings it back for a few seconds. */
export const deleteReadingRoute = defineRoute({
  method: 'DELETE',
  path: '/api/readings/:id',
  caller: 'curator',
  params: readingParams,
  input: emptyInput,
  handler: async ({ params, db }): Promise<DeletedAnswer> => {
    const deleted = await inWords('That\'s enough deleting for now.', () => db.asUser((tx) => deleteMyReading(tx, params.id)))
    if (!deleted) throw new ApiError(404, gone)
    return { deleted: true }
  },
})

/** The Undo after deleting a reading: only the caller's own, and only for a few seconds. */
export const restoreReadingRoute = defineRoute({
  method: 'POST',
  path: '/api/readings/:id/restore',
  caller: 'curator',
  params: readingParams,
  input: emptyInput,
  handler: async ({ params, db }): Promise<RestoredAnswer> => {
    const restored = await inWords('That\'s enough deleting for now.', () => db.asUser((tx) => restoreMyReading(tx, params.id)))
    if (!restored) throw new ApiError(409, 'It\'s too late to bring that back.')
    return { restored: true }
  },
})

function likeRoute(method: 'PUT' | 'DELETE') {
  return defineRoute({
    method,
    path: '/api/readings/:id/like',
    caller: 'curator',
    params: readingParams,
    input: emptyInput,
    handler: async ({ params, db }): Promise<LikeAnswer> => {
      const result = await inWords('That\'s enough likes for now.', () => db.asUser((tx) => setLike(tx, params.id, method === 'PUT')))
      if (result.kind === 'gone') throw new ApiError(404, gone)
      if (result.kind === 'refused') throw new ApiError(403, 'You can\'t like your own reading, or one on a picture you added.')
      return { liked: result.liked, likes: result.likes }
    },
  })
}

/** Likes a reading; pressing twice changes nothing. */
export const likeReadingRoute = likeRoute('PUT')
/** Takes a like back. */
export const unlikeReadingRoute = likeRoute('DELETE')

function saveRoute(method: 'PUT' | 'DELETE') {
  return defineRoute({
    method,
    path: '/api/images/:id/save',
    caller: 'curator',
    params: pictureParams,
    input: emptyInput,
    handler: async ({ params, db }): Promise<SaveAnswer> => {
      const done = await inWords('That\'s enough for now.', () => db.asUser((tx) => setSaved(tx, params.id, method === 'PUT')))
      if (!done) throw new ApiError(404, gone)
      return { saved: method === 'PUT' }
    },
  })
}

/** Saves a picture to the caller's field. */
export const savePictureRoute = saveRoute('PUT')
/** Takes it out again. */
export const unsavePictureRoute = saveRoute('DELETE')

/**
 * Changes a picture's details, for anyone signed in (Sahor, 2026-12-21). Only the fields sent change,
 * and the change is kept in the picture's history. Answers the details as everyone will see them.
 */
export const editDetailsRoute = defineRoute({
  method: 'PATCH',
  path: '/api/images/:id',
  caller: 'curator',
  params: pictureParams,
  input: editDetailsInput,
  handler: async ({ params, input, db }): Promise<EditDetailsAnswer> => {
    const checked = detailsToSave(input)
    if ('problem' in checked) throw new ApiError(400, checked.problem)
    return inWords(
      detailMessages.limit,
      () =>
        db.asUser(async (tx) => {
          if ((await editDetails(tx, params.id, checked.change)) === 'gone') throw new ApiError(404, gone)
          const details = await pictureCaption(tx, params.id)
          if (details === null) throw new ApiError(404, gone)
          return { details }
        }),
      // The message already says when.
      () => '',
    )
  },
})

/** Flags a picture, or a label, reading or change on one, for Sahor and Justin, with a reason. */
export const flagRoute = defineRoute({
  method: 'POST',
  path: '/api/flags',
  caller: 'curator',
  input: flagInput,
  handler: async ({ input, db }): Promise<FlagAnswer> => {
    const reason = reasonToSave(input.reason)
    if ('problem' in reason) throw new ApiError(400, reason.problem)
    const flagged = await inWords('That\'s as many flags as you can raise today.', () =>
      db.asUser((tx) => flag(tx, input.picture, input, reason.text)),
    )
    if (!flagged) throw new ApiError(404, gone)
    return { flagged: true }
  },
})

/**
 * Deletes the caller's own picture, for good, with everything on it, other people's labels and
 * readings included. A picture a hold or a flag keeps is hidden instead, with the same answer.
 */
export const deletePictureRoute = defineRoute({
  method: 'DELETE',
  path: '/api/images/:id',
  caller: 'curator',
  params: pictureParams,
  input: emptyInput,
  handler: async ({ params, db }): Promise<DeletedAnswer> => {
    const deleted = await inWords('That\'s enough deleting for now.', () => db.asUser((tx) => deleteMyPicture(tx, params.id)))
    if (!deleted) throw new ApiError(404, gone)
    return { deleted: true }
  },
})

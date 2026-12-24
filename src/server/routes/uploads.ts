// Adding a picture, in four routes, each for someone signed in, and a fifth that follows one
// (docs: architecture.md, "Next: the upload work"). The browser sends the file straight to R2 with a
// signed link, signed for the file's type and size; the API never sees it.
// The picture processor reads, checks and makes its files; the database decides everything else,
// and keeps every limit. Completing never waits for the files: the picture goes live when both its
// details and its files are saved, whichever comes second.
import { originalExtension, originalHeaders, webFileHeaders, webWidths, type Limits } from '../../../processor/src/contract.js'
import { normaliserVersion } from '../../shared/normaliser.js'
import { readLink } from '../../shared/link.js'
import {
  blockedMessage,
  completeUploadInput,
  duplicateMessage,
  isImageType,
  labelsForUpload,
  noLabelsMessage,
  refusalMessage,
  startUploadInput,
  tooLargeMessage,
  typeRefusedMessage,
  uploadParams,
  type CheckUploadAnswer,
  type CompleteUploadAnswer,
  type StartUploadAnswer,
  type UploadStatusAnswer,
} from '../../shared/uploads.js'
import {
  abandonUpload,
  beginCheck,
  recordCheck,
  saveDetails,
  saveFiles,
  startUpload,
  uploadLimits,
  uploadRefusals,
  uploadStatus,
} from '../data/uploads.js'
import { ApiError } from '../errors.js'
import { madeDisagrees, ProcessorFailed, type Inspected } from '../processor.js'
import { currentWebVersion } from '../storage/storage.js'
import { defineRoute, type SignedInDatabase, type UploadTools } from './define-route.js'

/**
 * How long the check route and the work after it may take, in milliseconds: inside the API's 90
 * seconds (vercel.json), with time left to end the draft. Work still running at 90 is cut off.
 */
export const checkBudget = 85_000

/** The least time a try at making the files starts with. With less left, the draft ends instead. */
export const leastMakeTime = 20_000

/**
 * Turns the database's refusals into answers. Its messages are passed on only when the upload steps
 * raised them, since those are written for people; one Postgres raised itself is never shown.
 */
export async function refusalsInWords<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    const code = (error as { code?: unknown }).code
    const ours = (error as { routine?: unknown }).routine === 'exec_stmt_raise'
    const message = ours && error instanceof Error ? error.message : ''
    switch (code) {
      case uploadRefusals.notThere:
        throw new ApiError(404, 'That upload isn\'t there.')
      case uploadRefusals.outOfOrder:
        throw new ApiError(409, message || 'That upload isn\'t ready for that.')
      case uploadRefusals.paused:
        throw new ApiError(503, 'Adding pictures is paused for now.')
      case uploadRefusals.tooMany:
        throw new ApiError(429, 'That\'s as many pictures as you can add for now. Try again tomorrow.')
      case uploadRefusals.invalid:
        throw new ApiError(400, message || 'The request is not valid.')
      case uploadRefusals.notAllowed:
        throw new ApiError(403, 'You can\'t add pictures right now.')
      default:
        throw error
    }
  }
}

/** One line in Vercel's logs: the step and its timings. Never a link, a key or the file's facts beyond its shape. */
function note(entry: Record<string, unknown>): void {
  console.log(JSON.stringify({ upload: true, ...entry }))
}

/**
 * POST /api/uploads: starts a draft and answers where to send the file. A file over the size limit is
 * refused before any draft is made; the link is signed for the declared size, so no other can be sent.
 */
export const startUploadRoute = defineRoute({
  method: 'POST',
  path: '/api/uploads',
  caller: 'curator',
  uploads: true,
  input: startUploadInput,
  handler: async ({ input, db, uploads }): Promise<StartUploadAnswer> => {
    const type = input.type.trim().toLowerCase()
    if (!isImageType(type)) throw new ApiError(415, typeRefusedMessage)
    const { draft, limits } = await refusalsInWords(() =>
      db.asUser(async (tx) => {
        const limits = await uploadLimits(tx)
        if (input.size > limits.bytes) throw new ApiError(413, tooLargeMessage(limits.bytes))
        return { draft: await startUpload(tx, type, uploads.visitorAddress), limits }
      }),
    )
    // Warm the processor while the file travels.
    uploads.background(uploads.processor.wake())
    const link = await uploads.links.browserUpload(draft.key, type, input.size)
    return { id: draft.id, link: link.url, contentType: type, expiresAt: link.expiresAt.toISOString(), maxBytes: limits.bytes }
  },
})

/**
 * POST /api/uploads/:id/check: once the file has arrived. A try is claimed first (three per draft,
 * committed before the processor is called). The processor inspects the file; a file BI doesn't take
 * ends the draft. Otherwise the duplicate check (committed before answering, so it counts), and, if it
 * passes, the files are made in the background while the person writes the caption.
 */
export const checkUploadRoute = defineRoute({
  method: 'POST',
  path: '/api/uploads/:id/check',
  caller: 'curator',
  uploads: true,
  params: uploadParams,
  handler: async ({ params, db, uploads }): Promise<CheckUploadAnswer> => {
    const deadline = Date.now() + checkBudget
    const id = params.id
    const { draft, limits } = await refusalsInWords(() =>
      db.asUser(async (tx) => ({ draft: await beginCheck(tx, id), limits: await uploadLimits(tx) })),
    )

    let inspected: Awaited<ReturnType<UploadTools['processor']['inspect']>>
    try {
      inspected = await uploads.processor.inspect({ upload: await uploads.links.processorRead(draft.key), limits })
    } catch (error) {
      if (!(error instanceof ProcessorFailed)) throw error
      note({ step: 'inspect', failed: error.message })
      // The draft stays: the check can be tried again.
      throw new ApiError(503, 'Pictures can\'t be checked right now. Try again in a moment.')
    }
    if (!inspected.ok) {
      note({ step: 'inspect', refused: inspected.refused })
      await refusalsInWords(() => db.asUser((tx) => abandonUpload(tx, id, true)))
      return { verdict: 'refused', reason: inspected.refused, message: refusalMessage(inspected.refused, limits) }
    }
    note({ step: 'inspect', type: inspected.type, width: inspected.width, height: inspected.height, frames: inspected.frames, bytes: inspected.bytes, ms: inspected.ms })

    const verdict = await refusalsInWords(() => db.asUser((tx) => recordCheck(tx, id, inspected.phash, inspected.pdq)))
    if (verdict.verdict === 'duplicate') {
      return { verdict: 'duplicate', duplicateOf: verdict.duplicateOf ?? '', message: duplicateMessage }
    }
    if (verdict.verdict === 'blocked') return { verdict: 'blocked', message: blockedMessage }

    uploads.background(makeFiles(db, uploads, id, draft.key, inspected, limits, deadline))
    return { verdict: 'ok' }
  },
})

/**
 * Has the processor make the files, then saves them. A failure is tried once more, if there's time
 * before the deadline; otherwise the draft ends, and its erasing deletes whatever was written. Runs
 * after the check has answered.
 */
export async function makeFiles(
  db: SignedInDatabase,
  uploads: UploadTools,
  id: string,
  key: string,
  inspected: Inspected,
  limits: Limits,
  deadline: number,
): Promise<void> {
  const extension = originalExtension[inspected.type]
  const end = () => db.asUser((tx) => abandonUpload(tx, id, true)).catch(() => undefined)
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const left = deadline - Date.now()
    if (left < leastMakeTime) {
      note({ step: 'make', attempt, failed: 'Not enough time left.' })
      await end()
      return
    }
    try {
      const made = await uploads.processor.make({
        upload: await uploads.links.processorRead(key),
        limits,
        sha256: inspected.sha256,
        original: await uploads.links.processorOriginal(key, extension, originalHeaders(inspected.type)),
        web: await Promise.all(
          webWidths.map(async (width) => ({ width, link: await uploads.links.processorWeb(key, currentWebVersion, width, webFileHeaders) })),
        ),
      }, left)
      if (!made.ok) {
        note({ step: 'make', refused: made.refused })
        await end()
        return
      }
      const problem = madeDisagrees(made, inspected, webWidths)
      if (problem !== null) {
        // The same file would be made the same way again: no second try.
        note({ step: 'make', attempt, failed: problem })
        await end()
        return
      }
      note({ step: 'make', attempt, ms: made.ms })
      const saved = await db.asUser((tx) =>
        saveFiles(tx, id, {
          type: made.type,
          width: made.width,
          height: made.height,
          bytes: made.bytes,
          webVersion: currentWebVersion,
          tone: made.tone,
          hue: made.hue,
        }),
      )
      note({ step: 'files saved', state: saved.state })
      return
    } catch (error) {
      const code = (error as { code?: unknown }).code
      // The person closed the upload meanwhile, or it was swept: nothing to save or end.
      if (code === uploadRefusals.notThere) return
      note({ step: 'make', attempt, failed: error instanceof Error ? error.message : 'error' })
      if (!(error instanceof ProcessorFailed) || attempt === 2) {
        await end()
        return
      }
    }
  }
}

/**
 * POST /api/uploads/:id/complete: the caption and the labels, normalised here, at least one (Sahor,
 * 2026-12-06). Never waits for the files.
 */
export const completeUploadRoute = defineRoute({
  method: 'POST',
  path: '/api/uploads/:id/complete',
  caller: 'curator',
  params: uploadParams,
  input: completeUploadInput,
  handler: async ({ params, input, db }): Promise<CompleteUploadAnswer> => {
    const labels = labelsForUpload(input.labels)
    if ('problem' in labels) throw new ApiError(400, labels.problem)
    if (labels.labels.length === 0) throw new ApiError(400, noLabelsMessage)
    const link = input.link === null ? null : readLink(input.link)
    if (link !== null && 'problem' in link) throw new ApiError(400, link.problem)
    const saved = await refusalsInWords(() =>
      db.asUser((tx) =>
        saveDetails(
          tx,
          params.id,
          { title: input.title, creator: input.creator, year: input.year, location: input.location, unknown: input.unknown, link: link?.link ?? null },
          labels.labels,
          normaliserVersion,
        ),
      ),
    )
    return { state: saved.state, duplicateOf: saved.duplicateOf }
  },
})

/** DELETE /api/uploads/:id: the person closed the panel. The same answer whether or not there was one. */
export const closeUploadRoute = defineRoute({
  method: 'DELETE',
  path: '/api/uploads/:id',
  caller: 'curator',
  params: uploadParams,
  handler: async ({ params, db }) => {
    await refusalsInWords(() => db.asUser((tx) => abandonUpload(tx, params.id, false)))
    return { closed: true }
  },
})


/**
 * GET /api/uploads/:id: how the caller's own upload stands, for the panel to follow after "Add to the
 * field". Private and never stored, like every answer about someone signed in. Changes nothing.
 */
export const uploadStatusRoute = defineRoute({
  method: 'GET',
  path: '/api/uploads/:id',
  caller: 'curator',
  params: uploadParams,
  handler: async ({ params, db }): Promise<UploadStatusAnswer> => ({ state: await db.asUser((tx) => uploadStatus(tx, params.id)) }),
})

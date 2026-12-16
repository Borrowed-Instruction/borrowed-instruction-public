// The upload panel's steps, apart from React so they can be tested: what a chosen file may be, the
// calls in order (start, send, check), the caption and labels as the API takes them, and following a
// picture after "Add to the field". The API and the database decide everything; this only shows their
// answers, and the API checks every value again.
import {
  blockedMessage,
  captionFields,
  duplicateMessage,
  fileType,
  labelsForUpload,
  noLabelsMessage,
  tooLargeMessage,
  uploadLabelsMax,
  uploadMaxBytes,
  type CheckUploadAnswer,
  type CompleteUploadAnswer,
  type CompleteUploadInput,
  type ImageType,
  type StartUploadAnswer,
  type UploadStatusAnswer,
} from '../../../shared/uploads'
import { ApiError, type CallOptions } from '../../api'

export type CaptionField = (typeof captionFields)[number]

/** What the person has typed: the four caption fields, which of them are unknown, and the link. */
export type CaptionDraft = {
  readonly title: string
  readonly creator: string
  readonly year: string
  readonly location: string
  readonly link: string
  readonly unknown: readonly CaptionField[]
}

export const blankCaption: CaptionDraft = { title: '', creator: '', year: '', location: '', link: '', unknown: [] }

/** Where the chosen file stands. Only `ok` lets the picture be added. */
export type FileStage =
  | { readonly stage: 'none' }
  /** Refused here or by the processor: another file is needed. */
  | { readonly stage: 'refused'; readonly message: string }
  | { readonly stage: 'sending' }
  | { readonly stage: 'checking' }
  | { readonly stage: 'ok' }
  | { readonly stage: 'duplicate'; readonly duplicateOf: number | null; readonly message: string }
  | { readonly stage: 'blocked'; readonly message: string }
  /** Something failed on the way: `check` asks again about the file already sent; `send` starts over. */
  | { readonly stage: 'failed'; readonly message: string; readonly retry: 'check' | 'send' }

/** The calls the steps make: uploadApi, or stand-ins in tests. */
export type UploadCalls = {
  start(type: ImageType, size: number, options?: CallOptions): Promise<StartUploadAnswer>
  send(link: string, file: Blob, type: ImageType, options?: CallOptions): Promise<void>
  check(id: string, options?: CallOptions): Promise<CheckUploadAnswer>
  complete(id: string, details: CompleteUploadInput, options?: CallOptions): Promise<CompleteUploadAnswer>
  close(id: string, options?: CallOptions): Promise<unknown>
  status(id: string, options?: CallOptions): Promise<UploadStatusAnswer>
}

/** A file as the panel sees it before sending: its name, the browser's type, and its size. */
export type ChosenFile = { readonly name: string; readonly type: string; readonly size: number }

/** The type to declare for a chosen file, or why it can't be sent: decided before anything is sent. */
export function firstLook(file: ChosenFile): { readonly type: ImageType } | { readonly problem: string } {
  const typed = fileType(file.name, file.type)
  if ('problem' in typed) return typed
  if (file.size < 1) return { problem: 'That file is empty.' }
  if (file.size > uploadMaxBytes) return { problem: tooLargeMessage(uploadMaxBytes) }
  return typed
}

/** The API's plain message for a failure, or a plain one of ours when BI couldn't be reached. */
export function inWords(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return 'BI can\'t be reached right now. Try again in a moment.'
}

const aborted = (signal: AbortSignal | undefined) => signal?.aborted === true

/**
 * Starts a draft for the file, sends it to the signed link, and has it checked, reporting each stage.
 * `draft` hears the draft's id once there is one, and null once the draft has ended, so the panel
 * knows what to close. Once `signal` is aborted (another file was chosen), it reports nothing and
 * tells `draft` nothing, so it can't touch the next file's draft.
 */
export async function sendAndCheck(
  file: Blob,
  type: ImageType,
  calls: UploadCalls,
  report: (stage: FileStage) => void,
  draft: (id: string | null) => void,
  signal?: AbortSignal,
): Promise<void> {
  const options = signal === undefined ? {} : { signal }
  report({ stage: 'sending' })
  let started: StartUploadAnswer
  try {
    started = await calls.start(type, file.size, options)
  } catch (error) {
    if (aborted(signal)) return
    // Too large, or not a type BI takes: another file is needed. Anything else may pass.
    const refused = error instanceof ApiError && (error.status === 413 || error.status === 415)
    report(refused ? { stage: 'refused', message: inWords(error) } : { stage: 'failed', message: inWords(error), retry: 'send' })
    return
  }
  // Another file was chosen meanwhile: this draft is no one's, so it ends here, and the panel's draft
  // (the other file's) is left alone.
  if (aborted(signal)) {
    void calls.close(started.id).catch(() => undefined)
    return
  }
  draft(started.id)
  try {
    await calls.send(started.link, file, started.contentType, options)
  } catch (error) {
    // The draft is no use without its file: end it, and start again on a retry.
    void calls.close(started.id).catch(() => undefined)
    if (aborted(signal)) return
    draft(null)
    report({ stage: 'failed', message: inWords(error), retry: 'send' })
    return
  }
  if (aborted(signal)) return
  await checkFile(started.id, calls, report, draft, signal)
}

/** Has the file already sent checked. A check that couldn't be made leaves the draft to try again. */
export async function checkFile(
  id: string,
  calls: UploadCalls,
  report: (stage: FileStage) => void,
  draft: (id: string | null) => void,
  signal?: AbortSignal,
): Promise<void> {
  report({ stage: 'checking' })
  let answer: CheckUploadAnswer
  try {
    answer = await calls.check(id, signal === undefined ? {} : { signal })
  } catch (error) {
    if (aborted(signal)) return
    // 503: the processor couldn't be reached and the draft stays. Anything else ended it, or its tries.
    const again = error instanceof ApiError && error.status === 503
    if (!again) draft(null)
    report({ stage: 'failed', message: inWords(error), retry: again ? 'check' : 'send' })
    return
  }
  if (aborted(signal)) return
  switch (answer.verdict) {
    case 'ok':
      report({ stage: 'ok' })
      return
    case 'duplicate':
      draft(null)
      report({ stage: 'duplicate', duplicateOf: pictureId(answer.duplicateOf), message: answer.message })
      return
    case 'blocked':
      draft(null)
      report({ stage: 'blocked', message: answer.message })
      return
    case 'refused':
      draft(null)
      report({ stage: 'refused', message: answer.message })
      return
  }
}

/** A picture's id from the API's text, or null for anything that isn't one. */
export function pictureId(id: string | null): number | null {
  if (id === null || !/^[1-9][0-9]{0,15}$/.test(id)) return null
  const value = Number(id)
  return Number.isSafeInteger(value) ? value : null
}

/** Whether a caption field is given or marked unknown. */
const settled = (caption: CaptionDraft, field: CaptionField) => caption.unknown.includes(field) || caption[field].trim() !== ''

/** The caption and labels as POST /api/uploads/:id/complete takes them: each field given, or null and unknown. */
export function completeInput(caption: CaptionDraft, labels: readonly string[]): CompleteUploadInput {
  const field = (name: CaptionField) => (caption.unknown.includes(name) ? null : caption[name].trim())
  const link = caption.link.trim()
  return {
    title: field('title'),
    creator: field('creator'),
    year: field('year'),
    location: field('location'),
    unknown: captionFields.filter((name) => caption.unknown.includes(name)),
    link: link === '' ? null : link,
    labels: [...labels],
  }
}

/** What still stops the picture being added, in words, or null when it can be. */
export function missing(stage: FileStage, caption: CaptionDraft, labels: readonly string[]): string | null {
  if (stage.stage === 'none' || stage.stage === 'refused' || stage.stage === 'duplicate' || stage.stage === 'blocked') return 'Choose a picture.'
  if (!captionFields.every((field) => settled(caption, field))) return 'Give the title, creator, year and location, or mark each unknown.'
  if (labels.length === 0) return noLabelsMessage
  if (stage.stage === 'failed') return 'Try the picture again, or choose another.'
  if (stage.stage !== 'ok') return 'Wait for the picture to be checked.'
  return null
}

/**
 * Adds a typed label to those staged: the labels as typed, or why it can't be added, or null for
 * nothing typed. The API normalises and checks them again.
 */
export function addLabel(labels: readonly string[], typed: string): { readonly labels: string[] } | { readonly problem: string } | null {
  const label = typed.trim()
  if (label === '') return null
  if (labels.length >= uploadLabelsMax) return { problem: `${uploadLabelsMax} is the limit.` }
  const before = labelsForUpload(labels)
  const after = labelsForUpload([...labels, label])
  if ('problem' in after) return after
  if ('labels' in before && after.labels.length === before.labels.length) return { problem: 'That label is already given.' }
  return { labels: [...labels, label] }
}

/** A staged label as it will be saved, for its chip; the text as typed if it can't be saved. */
export function savedLabel(typed: string): string {
  const saved = labelsForUpload([typed])
  return 'labels' in saved ? (saved.labels[0]?.text ?? typed) : typed
}

/** The last picture added, as the status line follows it. */
export type Following =
  | { readonly state: 'adding'; readonly id: string }
  | { readonly state: 'live'; readonly id: number | null }
  | { readonly state: 'gone' }
  | { readonly state: 'slow' }
  | { readonly state: 'duplicate'; readonly id: number | null; readonly message: string }
  | { readonly state: 'blocked'; readonly message: string }

/** Where a picture stands once its caption and labels are saved. */
export function afterComplete(id: string, answer: CompleteUploadAnswer): Following {
  switch (answer.state) {
    case 'live':
      return { state: 'live', id: pictureId(id) }
    case 'waiting':
      return { state: 'adding', id }
    case 'duplicate':
      return { state: 'duplicate', id: pictureId(answer.duplicateOf), message: duplicateMessage }
    case 'blocked':
      return { state: 'blocked', message: blockedMessage }
  }
}

/** How often, and for how long, the panel asks after a picture being made (Sahor, 2026-12-06). */
export const followEvery = 2_000
export const followFor = 120_000

/** Waits, unless aborted first. */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (aborted(signal)) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

/**
 * Asks after a picture being made until it's live or gone, or `within` runs out. A failed ask is
 * asked again: the picture may still arrive. Reports nothing once `signal` is aborted.
 */
export async function follow(
  id: string,
  status: UploadCalls['status'],
  report: (following: Following) => void,
  options: { readonly signal?: AbortSignal; readonly every?: number; readonly within?: number; readonly wait?: typeof pause; readonly now?: () => number } = {},
): Promise<void> {
  const { signal, every = followEvery, within = followFor, wait = pause, now = Date.now } = options
  const end = now() + within
  for (;;) {
    await wait(every, signal)
    if (aborted(signal)) return
    let state: UploadStatusAnswer['state'] = 'waiting'
    try {
      state = (await status(id, signal === undefined ? {} : { signal })).state
    } catch {
      // Asked again next time.
    }
    if (aborted(signal)) return
    if (state === 'live') return report({ state: 'live', id: pictureId(id) })
    if (state === 'gone') return report({ state: 'gone' })
    if (now() >= end) return report({ state: 'slow' })
  }
}

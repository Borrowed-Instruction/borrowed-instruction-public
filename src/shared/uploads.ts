// The upload routes' shapes, answers and messages, for the API and the upload panel. Nothing here is
// secret. The API checks every value again, and the database once more.
import { z } from 'zod'
import { imageTypes, type ImageType, type Limits, type Refusal } from '../../processor/src/contract.js'
import { labelIsTooLong, labelTooLongMessage } from './labels.js'
import { labelToSave } from './normaliser.js'
import { readYear } from './year.js'

export { imageTypes, type ImageType }

/**
 * What to say about any file BI doesn't take, whatever it is: GIF (not for now: Sahor, 2026-12-13),
 * AVIF (Sahor, 2026-11-17), HEIC and HEIF, and everything else. Justin's wording (2026-12-13); it
 * names exactly the formats in imageTypes (tests/server/shared-uploads.test.ts checks).
 */
export const typeRefusedMessage =
  'This file type isn\'t supported. Please upload an image in one of the following formats: JPEG, PNG, or WebP.'

/** Whether a type is one BI takes. */
export function isImageType(type: string): type is ImageType {
  return (imageTypes as readonly string[]).includes(type)
}

/** The types a file's name gives away, for a file the browser gives no type. Only BI's own. */
const typesByExtension: Readonly<Record<string, ImageType>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

/**
 * The type to declare for a file the panel was given, from what the browser says, or from the file's
 * name when the browser says nothing, or Justin's message instead, before anything is sent. Only a
 * guide for the person: the processor reads the file's own first bytes.
 */
export function fileType(name: string, browserType: string): { readonly type: ImageType } | { readonly problem: string } {
  const type = browserType.trim().toLowerCase()
  if (isImageType(type)) return { type }
  const dot = name.lastIndexOf('.')
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
  const named = Object.hasOwn(typesByExtension, extension) ? typesByExtension[extension] : undefined
  if (type === '' && named !== undefined) return { type: named }
  return { problem: typeRefusedMessage }
}

/** What to say when the processor refuses a file, given the limits it was checked against. */
export function refusalMessage(refusal: Refusal, limits: Limits): string {
  switch (refusal) {
    case 'type':
      return typeRefusedMessage
    case 'bytes':
      return tooLargeMessage(limits.bytes)
    case 'pixels':
      return `That picture is larger than BI takes: at most ${Math.floor(limits.pixels / 1_000_000)} megapixels, and fewer for an animation.`
    case 'frames':
      return `That animation has more than ${limits.frames} frames.`
    case 'unreadable':
      return 'That file seems to be damaged, so it can\'t be read.'
    case 'missing':
      return 'The file didn\'t arrive. Try adding it again.'
    case 'changed':
      return 'The file changed while it was being checked. Try adding it again.'
  }
}

/**
 * POST /api/uploads: the file's type and its size in bytes. The type is checked in the route, so any
 * other type gets Justin's message. The size is signed into the link, so no other size can be sent with it.
 */
export const startUploadInput = z.object({ type: z.string().min(1).max(100), size: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }).strict()

/** What to say about a file over the size limit, before anything is sent. */
export const tooLargeMessage = (maxBytes: number) => `That file is larger than ${Math.floor(maxBytes / (1024 * 1024))} MB.`

/** The most labels given with an upload: the database's upload_labels_max (tests/db/upload-routes.test.ts keeps them equal). */
export const uploadLabelsMax = 6

/**
 * The largest file the panel sends: the database's upload_max_bytes, 25 MB (the same test keeps them
 * equal). The API reads the setting itself and refuses a larger file before making a link.
 */
export const uploadMaxBytes = 26_214_400

/** Every picture needs at least one label (Sahor, 2026-12-06): one without any is in no field. */
export const noLabelsMessage = 'Give the picture at least one label.'

/** :id in /api/uploads/:id/... : a picture's id. */
export const uploadParams = z.object({ id: z.string().regex(/^[1-9][0-9]{0,17}$/) })

/** No control characters (tabs and line breaks included), as the database requires. */
const noControl = (text: string) =>
  [...text].every((character) => {
    const code = character.codePointAt(0) ?? 0
    return code >= 32 && (code < 127 || code > 159)
  })

/**
 * No half of a character: a surrogate without its pair (a pasted emoji cut in two) can't be stored, and
 * would otherwise fail in the database. Spreading a string keeps each pair together, so a code point in
 * the surrogate range is one on its own.
 */
const wholeCharacters = (text: string) =>
  [...text].every((character) => {
    const code = character.codePointAt(0) ?? 0
    return code < 0xd800 || code > 0xdfff
  })

/** Text that can be saved: no control characters, and no broken ones. */
export const savable = (text: string) => noControl(text) && wholeCharacters(text)

/** The first `most` characters, never cutting a pair in two. */
const clip = (text: string, most: number) => [...text].slice(0, most).join('')

/** A caption field: its length counted in characters, as the database and the panel count it. */
const captionField = (most: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(10_000)
    .refine((text) => [...text].length <= most)
    .refine(savable)
    .nullable()

/** A year in one of the forms BI takes, as it'll be saved (year.ts). */
const yearField = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .transform((typed, context) => {
    const read = readYear(typed)
    if ('year' in read) return read.year
    context.addIssue({ code: 'custom', message: read.problem })
    return z.NEVER
  })
  .nullable()

export const captionFields = ['title', 'creator', 'year', 'location'] as const

/** POST /api/uploads/:id/complete: the caption, each field given or marked unknown, the link and the labels as typed. */
export const completeUploadInput = z
  .object({
    title: captionField(300),
    creator: captionField(300),
    year: yearField,
    location: captionField(300),
    unknown: z.array(z.enum(captionFields)).max(captionFields.length),
    // What kind of link it is, and how long, the route says in words (link.ts).
    link: z.string().trim().min(1).max(10_000).refine(savable).nullable(),
    labels: z.array(z.string().min(1).max(200)).max(20),
  })
  .strict()
  .refine(
    (caption) =>
      new Set(caption.unknown).size === caption.unknown.length &&
      captionFields.every((field) => (caption[field] === null) === caption.unknown.includes(field)),
    'Give each of the title, creator, year and location, or mark it unknown.',
  )

export type CompleteUploadInput = z.infer<typeof completeUploadInput>

/** A label as it's saved: the normalised text, and the text as typed. */
export type UploadLabel = { readonly text: string; readonly raw: string }

/**
 * One label as typed, as it would be saved: null for nothing but spaces, or the problem that keeps it
 * from being saved, so the person can fix it before anything is sent. Used for an upload's labels and
 * for a label added to an opened picture.
 */
export function labelToAdd(raw: string): { readonly label: UploadLabel } | { readonly problem: string } | null {
  const shown = raw.trim()
  if (shown === '') return null
  if (!noControl(shown)) return { problem: 'A label can\'t contain control characters.' }
  if (!wholeCharacters(shown)) return { problem: 'A label has a broken character in it. Type it again.' }
  if (shown.includes('/')) return { problem: `"${clip(shown, 60)}": a label can't contain "/".` }
  // Three words at most: refused whole, never cut to three, which would save another label.
  if (labelIsTooLong(shown)) return { problem: labelTooLongMessage }
  // Longer than the routes take as typed, however little of it would be kept.
  if (shown.length > 200) return { problem: `"${clip(shown, 60)}…" is too long for a label.` }
  const text = labelToSave(shown)
  if (text === '') return { problem: `"${clip(shown, 60)}" has no words BI can keep.` }
  if (text.length > 100) return { problem: `"${clip(shown, 60)}…" is too long for a label.` }
  return { label: { text, raw: shown } }
}

/**
 * The labels given with an upload, normalised, each once. A label that can't be saved names the
 * problem instead, so the person can fix it before anything is saved.
 */
export function labelsForUpload(typed: readonly string[]): { readonly labels: UploadLabel[] } | { readonly problem: string } {
  const labels: UploadLabel[] = []
  for (const raw of typed) {
    const one = labelToAdd(raw)
    if (one === null) continue
    if ('problem' in one) return one
    // The database keeps each label once; a second spelling of the same label adds nothing.
    if (!labels.some((label) => label.text === one.label.text)) labels.push(one.label)
  }
  return { labels }
}

/** What POST /api/uploads answers: the draft, and where to send the file, with PUT, before the link runs out. */
export type StartUploadAnswer = {
  id: string
  link: string
  /** The Content-Type the PUT must carry: the link was signed for it. */
  contentType: ImageType
  /** When the link runs out, as an ISO date. */
  expiresAt: string
  maxBytes: number
}

/** What POST /api/uploads/:id/check answers. Only `ok` goes on to the caption. */
export type CheckUploadAnswer =
  | { verdict: 'ok' }
  | { verdict: 'duplicate'; duplicateOf: string; message: string }
  | { verdict: 'blocked'; message: string }
  | { verdict: 'refused'; reason: Refusal; message: string }

/** What POST /api/uploads/:id/complete answers. `waiting`: live as soon as its files are made. */
export type CompleteUploadAnswer = {
  state: 'waiting' | 'live' | 'duplicate' | 'blocked'
  duplicateOf: string | null
}

/**
 * What GET /api/uploads/:id answers about the caller's own upload: still being made (`waiting`), in
 * the library (`live`), or no longer there to follow (`gone`): its files failed, or it was closed,
 * swept or taken down.
 */
export type UploadStatusAnswer = { state: 'waiting' | 'live' | 'gone' }

/**
 * The hosts the browser sends a file to: R2's address for BI's account, which only signed links open.
 * The one place browser code talks to anything but BI's own API (Sahor, 2026-12-06). The page's
 * connect-src lists the same hosts (tests/config/vercel-json.test.ts keeps the two the same).
 */
export const uploadHosts = ['c6aeb7308918155802c8ea1d0d5769c6.r2.cloudflarestorage.com'] as const

export const duplicateMessage = 'That picture is already in the library.'
export const blockedMessage = 'That picture can\'t be added to BI.'

// Contributing on an opened picture (pull request 21): the inputs the routes take, the rules for
// what people write, and what each route answers. The browser checks first, so people can fix what
// they typed; the API checks again, and the database again.
import { z } from 'zod'
import type { PictureCaption } from './details.js'
import type { LabelInUse, Reading } from './library.js'

/** The longest reading, in characters: the database's reading_max_chars setting (a test keeps the two equal). */
export const readingMaxChars = 1000

/** The longest reason given with a flag or a request for a label to come off, as the prototype's box allows. */
export const reasonMaxChars = 300

// An id in a path: a positive whole number of at most 15 digits, so it stays exact as a JavaScript number.
const idText = z.string().regex(/^[1-9][0-9]{0,14}$/).transform(Number)
const idNumber = z.number().int().min(1).max(999_999_999_999_999)

/** A label on a picture: /api/images/:id/labels/:label. */
export const labelOnPictureParams = z.object({ id: idText, label: idText })

/** A reading: /api/readings/:id. */
export const readingParams = z.object({ id: idText })

/**
 * POST /api/images/:id/labels: the label as typed. The API normalises it (labelToAdd, in uploads.ts).
 * pairedWith: in Reading Mode, the picture on the other side (pull request 22).
 */
export const addLabelInput = z.object({ text: z.string().min(1).max(200), pairedWith: idNumber.optional() }).strict()

/**
 * POST /api/images/:id/readings: the reading as typed. The API makes it plain text (readingToSave).
 * pairedWith: in Reading Mode, the picture on the other side (pull request 22).
 */
export const readingInput = z.object({ text: z.string().min(1).max(10_000), pairedWith: idNumber.optional() }).strict()

/** A reason as typed: for a flag, or a request for a label to come off. The API checks it (reasonToSave). */
export const reasonInput = z.object({ reason: z.string().min(1).max(2_000) }).strict()

/** What to flag on a picture: at most one of these, or the picture itself. */
export type FlagTarget = { readonly label?: number; readonly reading?: number; readonly edit?: number }

/**
 * POST /api/flags: why, and what: a picture, or one thing on it (a label, a reading, or a change to its
 * details).
 */
export const flagInput = z
  .object({
    picture: idNumber,
    label: idNumber.optional(),
    reading: idNumber.optional(),
    edit: idNumber.optional(),
    reason: z.string().min(1).max(2_000),
  })
  .strict()
  .refine((input) => [input.label, input.reading, input.edit].filter((id) => id !== undefined).length <= 1, 'Flag one thing at a time.')

/** A write with nothing to say: PUT and DELETE send an empty JSON object. */
export const emptyInput = z.object({}).strict()

type Saved = { readonly text: string } | { readonly problem: string }

/** True for a character the database refuses: a control character other than a line break. */
const isControl = (code: number) => (code < 32 && code !== 10) || (code >= 127 && code <= 159)

/**
 * Plain text as the database keeps it: line breaks kept (as \n), tabs made spaces, spaces at the end
 * of each line and around the whole dropped, and at most one blank line in a row. Refuses other
 * control characters and half a character.
 */
function plainText(raw: string, most: number, what: string): Saved {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[  ]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (text === '') return { problem: `Write ${what} first.` }
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (code >= 0xd800 && code <= 0xdfff) return { problem: 'There\'s a broken character in it. Type it again.' }
    if (isControl(code)) return { problem: 'It can\'t contain control characters.' }
  }
  if ([...text].length > most) return { problem: `That's longer than ${most.toLocaleString('en-GB')} characters.` }
  return { text }
}

/** A reading as it's saved, or why it can't be. */
export const readingToSave = (raw: string): Saved => plainText(raw, readingMaxChars, 'something')

/** A reason as it's saved, or why it can't be. */
export const reasonToSave = (raw: string): Saved => plainText(raw, reasonMaxChars, 'a reason')

/** What GET /api/me/images/:id answers: only what the signed-in person has done on a picture. Never cached. */
export type MyPictureAnswer = {
  /** They uploaded it: they may delete it, and can't like readings on it. */
  readonly uploadedByMe: boolean
  readonly saved: boolean
  /** They have a flag on it that's still open. */
  readonly flagged: boolean
  /** The labels they added to it, still on it, so they show before the cached answer has them. */
  readonly myLabels: LabelInUse[]
  /** Their readings on it, for the same reason. */
  readonly myReadings: Reading[]
  /** The readings on it they like. */
  readonly liked: number[]
  /** The labels on it they've asked to come off, still waiting for an answer. */
  readonly removalRequested: number[]
  /** The readings on it they have an open flag on. */
  readonly flaggedReadings: number[]
  /** Its details now, so a change made a moment ago shows before the cached answer has it. */
  readonly details: PictureCaption
}

/**
 * What adding a label answers: the label with its count, and what happened. added: its field was
 * already open. waiting: it isn't open yet. opened: this label opened it. already: the picture carried
 * it already.
 */
export type AddLabelAnswer = {
  readonly outcome: 'added' | 'waiting' | 'opened' | 'already'
  readonly label: LabelInUse
}

/** What a deletion answers. A picture something keeps is "deleted" too: the person isn't told why it stays. */
export type DeletedAnswer = { readonly deleted: true }

/** What leaving a reading answers: the reading, as everyone will see it. */
export type ReadingAnswer = { readonly reading: Reading }

/** What the Undo after deleting a reading answers. */
export type RestoredAnswer = { readonly restored: true }

/** What liking or unliking answers: whether the person likes it now, and its count. */
export type LikeAnswer = { readonly liked: boolean; readonly likes: number }

/** What saving or unsaving answers. */
export type SaveAnswer = { readonly saved: boolean }

/** What a flag answers. Flagging twice answers as once. */
export type FlagAnswer = { readonly flagged: true }

/** What asking for a label to come off answers. Asking twice answers as once. */
export type RemovalAnswer = { readonly requested: true }

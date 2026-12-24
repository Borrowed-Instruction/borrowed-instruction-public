// The "Edit details" form (pull request 26), apart from React so it can be tested: what's typed, which
// fields changed, and how saving them is going. Only the changed ones are sent. The API and the database
// check them. The picture's steps keep it (contributing.ts), so closing the drawer loses nothing
// that's on its way or wasn't taken.
import type { EditDetailsInput, PictureCaption } from '../../../shared/details'
import { captionFields } from '../../../shared/uploads'
import type { CaptionField } from '../../../shared/library'
import { isUnknown, unknownWord } from '../caption-rows'

export type DetailsDraft = {
  readonly title: string
  readonly creator: string
  readonly year: string
  readonly location: string
  readonly link: string
}

/** The form as it opens: what the picture says now, with the word Unknown where nobody knows. */
export function draftOf(details: PictureCaption): DetailsDraft {
  return {
    title: details.title ?? unknownWord,
    creator: details.creator ?? unknownWord,
    year: details.year ?? unknownWord,
    location: details.location ?? unknownWord,
    link: details.link ?? '',
  }
}

/** What the picture says now, as text: blank where nobody knows. What's there already isn't checked again. */
export function savedText(details: PictureCaption): DetailsDraft {
  return {
    title: details.title ?? '',
    creator: details.creator ?? '',
    year: details.year ?? '',
    location: details.location ?? '',
    link: details.link ?? '',
  }
}

/**
 * The fields that differ from what the picture says, as PATCH /api/images/:id takes them. A field
 * emptied, or given the word Unknown, is sent as unknown.
 */
export function changesIn(draft: DetailsDraft, details: PictureCaption): EditDetailsInput {
  const change: EditDetailsInput = {}
  const opened = draftOf(details)
  for (const field of captionFields) {
    const typed = draft[field].trim()
    if (typed === opened[field]) continue
    if (!isUnknown(typed)) change[field] = { value: draft[field] }
    else if (details[field] !== null) change[field] = { unknown: true }
  }
  const link = draft.link.trim()
  if (link !== (details.link ?? '')) change.link = link === '' ? { none: true } : { value: link }
  return change
}

/** Whether there's anything to save. */
export function hasChanges(change: EditDetailsInput): boolean {
  return Object.keys(change).length > 0
}

/** The form with a field typed into. */
export function withField(draft: DetailsDraft, field: CaptionField | 'link', value: string): DetailsDraft {
  return { ...draft, [field]: value }
}

/** Edit details as it stands on a picture. */
export type DetailsEdit = {
  /** What the picture said when the form opened: what's compared with, so a field nobody touched is never sent. */
  readonly from: PictureCaption
  readonly draft: DetailsDraft
  /** A save is on its way: nothing in the form can change. */
  readonly sending: boolean
  /** Why it wasn't saved. */
  readonly problem: string | null
  /** It has just been saved, and the drawer closes. */
  readonly saved: boolean
}

/** A form with nothing typed yet, from what the picture says. */
export function editOf(details: PictureCaption, saved = false): DetailsEdit {
  return { from: details, draft: draftOf(details), sending: false, problem: null, saved }
}

/**
 * Whether the form holds something that would be lost: a save on its way, or changes that weren't
 * taken. It's then kept as it is when the drawer closes, and ← and → stay on the picture.
 */
export function holdsChanges(edit: DetailsEdit | null): boolean {
  if (edit === null) return false
  return edit.sending || (edit.problem !== null && hasChanges(changesIn(edit.draft, edit.from)))
}

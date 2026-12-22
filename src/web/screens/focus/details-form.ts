// The "Edit details" form (pull request 26), apart from React so it can be tested: what's typed, and
// which fields changed. Only those are sent. The API and the database check them.
import type { EditDetailsInput, PictureCaption } from '../../../shared/details'
import { captionFields } from '../../../shared/uploads'
import type { CaptionField } from '../../../shared/library'

export type DetailsDraft = {
  readonly title: string
  readonly creator: string
  readonly year: string
  readonly location: string
  readonly link: string
  readonly unknown: readonly CaptionField[]
}

/** The form as it opens: what the picture says now. */
export function draftOf(details: PictureCaption): DetailsDraft {
  return {
    title: details.title ?? '',
    creator: details.creator ?? '',
    year: details.year ?? '',
    location: details.location ?? '',
    link: details.link ?? '',
    unknown: details.unknown,
  }
}

/**
 * The fields that differ from what the picture says, as PATCH /api/images/:id takes them. A field
 * emptied and not marked unknown is sent empty, so it's refused in words rather than left as it was.
 */
export function changesIn(draft: DetailsDraft, details: PictureCaption): EditDetailsInput {
  const change: EditDetailsInput = {}
  for (const field of captionFields) {
    const unknown = draft.unknown.includes(field)
    const wasUnknown = details.unknown.includes(field)
    if (unknown) {
      if (!wasUnknown) change[field] = { unknown: true }
    } else if (wasUnknown || draft[field].trim() !== (details[field] ?? '')) {
      change[field] = { value: draft[field] }
    }
  }
  const link = draft.link.trim()
  if (link !== (details.link ?? '')) change.link = link === '' ? { none: true } : { value: link }
  return change
}

/** Whether there's anything to save. */
export function hasChanges(change: EditDetailsInput): boolean {
  return Object.keys(change).length > 0
}

// A picture's four caption fields as the forms show them, in the prototype's order, with its
// placeholders: in the upload panel and in Edit details.
import type { CaptionField } from '../../shared/library'

export const captionRows: ReadonlyArray<{ field: CaptionField; label: string; placeholder: string }> = [
  { field: 'title', label: 'Title', placeholder: 'what the picture is called' },
  { field: 'creator', label: 'Creator', placeholder: 'who made it — artist, photographer or publication' },
  { field: 'year', label: 'Year', placeholder: String(new Date().getFullYear()) },
  { field: 'location', label: 'Location', placeholder: 'where it was taken or found' },
]

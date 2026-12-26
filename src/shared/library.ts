// What the read routes take and answer (pull request 17): the public screens' data, for the API and
// the browser alike. Anyone may call these routes, and Vercel's CDN keeps their answers, so nothing
// here depends on who asks. People appear only as usernames: never an account id, a status, a hash
// or a legal hold.
import { z } from 'zod'
import type { ImageHost } from './images.js'

/** The most labels one search may hold. */
export const maxSearchLabels = 5
/** Pictures in one page of a field, newest first. */
export const fieldPageSize = 200
/** Articles in one page of the list, newest first. */
export const articlesPageSize = 20
/** The longest a label may be, as the database allows (labels.text). */
export const maxLabelLength = 100

// An id in a path or a query string: a positive whole number of at most 15 digits, so it stays exact
// as a JavaScript number.
const idText = z.string().regex(/^[1-9][0-9]{0,14}$/).transform(Number)

/**
 * A search's terms, as the browser sends them and the API reads them: split at "/", trimmed, single
 * spaces, lowercase, without repeats, in the order typed. Empty terms are dropped.
 */
export function searchTerms(q: string): string[] {
  const terms = q
    .split('/')
    .map((term) => term.trim().replace(/\s+/g, ' ').toLowerCase())
    .filter((term) => term.length > 0)
  return [...new Set(terms)]
}

/**
 * The query string's q for a search: its terms in alphabetical order, so the same search, however it
 * was typed, asks for one cached answer.
 */
export function searchQuery(terms: string[]): string {
  return [...new Set(terms)].sort().join('/')
}

const hasControl = /[\p{Cc}\p{Cf}]/u

/** What's wrong with a search's terms, in words, or null: the limits of fieldInput, for the screens. */
export function searchProblem(terms: readonly string[]): string | null {
  if (terms.length > maxSearchLabels) return 'A search holds one to five labels.'
  if (terms.some((term) => [...term].length > maxLabelLength)) return `A label in a search is at most ${maxLabelLength} characters.`
  if (terms.some((term) => hasControl.test(term))) return 'There\'s a hidden character in that search. Type it again.'
  return null
}

export const fieldInput = z.object({
  q: z
    .string()
    .max(maxSearchLabels * (maxLabelLength + 1))
    .transform(searchTerms)
    .refine((terms) => terms.length >= 1 && terms.length <= maxSearchLabels, 'One to five labels.')
    .refine((terms) => terms.every((term) => [...term].length <= maxLabelLength && !hasControl.test(term)), 'A label is too long.'),
  after: idText.optional(),
})

export const pictureParams = z.object({ id: idText })
export const articleParams = z.object({ id: idText })
export const articlesInput = z.object({ after: idText.optional() })

/** A picture's file: an image address is built from it (src/shared/images.ts). */
export type PictureFile = {
  readonly key: string
  /** Which set of web sizes is current: the w{version}/ folder. */
  readonly version: number
}

/** A picture, as every board, row and thumbnail shows it. */
export type Picture = {
  readonly id: number
  /** Height divided by width. */
  readonly ratio: number
  /** The main colour, as #rrggbb, and its hue (0 to 359), worked out when it was processed. No screen uses them since Rearrange lost Colour (pull request 25). */
  readonly tone: string | null
  readonly hue: number | null
  readonly title: string | null
  readonly year: string | null
  readonly file: PictureFile
}

/** A picture with its labels' text, A→Z, for the rankings on Home. */
export type LabelledPicture = Picture & { readonly labels: string[] }

export type CaptionField = 'title' | 'creator' | 'year' | 'location'

/** An opened picture: everything a board shows, and the rest of its caption. */
export type PictureDetails = Picture & {
  readonly creator: string | null
  readonly location: string | null
  /** The caption fields its uploader marked as unknown. */
  readonly unknown: CaptionField[]
  /** Where it came from: only ever an http or https address, else null. */
  readonly link: string | null
}

/** A label in use: live, and carried by at least one visible picture. */
export type LabelInUse = {
  readonly id: number
  readonly text: string
  /** A sentence's initials (four words or more), else null. */
  readonly initials: string | null
  readonly isSentence: boolean
  /** How many pictures carry it. */
  readonly images: number
  /**
   * Whether its field is open. Once open, a field stays open. When a closed one opens is never sent:
   * the screens don't show how close a label is (Justin and Sahor, 2026-12-13).
   */
  readonly open: boolean
}

export type LabelsAnswer = {
  /** Every label in use, A→Z. */
  readonly labels: LabelInUse[]
}

export type FieldAnswer =
  | {
      readonly kind: 'pictures'
      readonly imageHost: ImageHost | null
      /** The labels the search found, in the order typed. */
      readonly labels: LabelInUse[]
      /** Newest first. */
      readonly pictures: Picture[]
      /** The `after` for the next page, or null at the end. */
      readonly next: number | null
    }
  /** The first label whose field isn't open yet. */
  | { readonly kind: 'waiting'; readonly label: LabelInUse }
  /** Every label's field is open, but no picture carries them all. */
  | { readonly kind: 'apart'; readonly labels: LabelInUse[] }
  /** A term that matches no label in use. */
  | { readonly kind: 'nothing'; readonly term: string }
  /** Initials that match several sentences: the screen asks which. */
  | { readonly kind: 'choose'; readonly term: string; readonly options: LabelInUse[] }

export type Reading = {
  readonly id: number
  /** The author's username. */
  readonly author: string
  /** Plain text, line breaks kept. */
  readonly text: string
  readonly likes: number
  /** When it was written, as an ISO 8601 time. */
  readonly at: string
  /** The picture's pinned reading: the most liked, once it has enough likes. */
  readonly pinned: boolean
}

export type PictureAnswer = {
  readonly imageHost: ImageHost | null
  readonly picture: PictureDetails
  /** Its labels, A→Z. */
  readonly labels: LabelInUse[]
  /** Its readings: the pinned one first, then the most liked, then the earliest. */
  readonly readings: Reading[]
}

export type ArticleCard = {
  readonly id: number
  readonly title: string
  readonly subtitle: string | null
  readonly category: string | null
  readonly author: string
  /** When it was published, as an ISO 8601 time. */
  readonly publishedAt: string
  /** Its cover, while that picture is visible. */
  readonly cover: Picture | null
}

/** A block of an article. A picture that isn't visible any more is null: the screen shows a grey plate. */
export type ArticleBlock =
  | { readonly kind: 'p' | 'quote'; readonly text: string }
  | { readonly kind: 'image'; readonly picture: Picture | null; readonly caption: string | null }
  | { readonly kind: 'pair'; readonly pictures: [Picture | null, Picture | null]; readonly caption: string | null }

export type ArticlesAnswer = {
  readonly imageHost: ImageHost | null
  readonly articles: ArticleCard[]
  /** The `after` for the next page, or null at the end. */
  readonly next: number | null
}

export type ArticleAnswer = {
  readonly imageHost: ImageHost | null
  readonly article: ArticleCard & { readonly body: ArticleBlock[] }
}

/** One row of Home's rankings: one picture (or a pair) and its number. */
export type PictureRank = { readonly pictures: LabelledPicture[]; readonly n: number }
export type LabelRank = { readonly label: LabelInUse; readonly pictures: Picture[] }

export type HomeAnswer = {
  readonly imageHost: ImageHost | null
  /** The pictures carrying the most labels. */
  readonly mostLabeled: PictureRank[]
  /** The pictures with readings from the most different people, their uploader left out. */
  readonly mostReadings: PictureRank[]
  /** The pairs read together in Reading Mode by the most different people. */
  readonly mostPaired: PictureRank[]
  /** The open fields carrying the most pictures, each with its newest few. */
  readonly mostImages: LabelRank[]
  /** The newest articles. */
  readonly articles: ArticleCard[]
  /** The newest pictures, with their labels in use: for Home's background, its picture game, and the loader. */
  readonly pictures: LabelledPicture[]
}

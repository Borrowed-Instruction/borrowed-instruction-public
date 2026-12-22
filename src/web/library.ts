// The library as the screens draw it, made from the read routes' answers (src/shared/library.ts).
// Image addresses are built only by src/shared/images.ts, at the image host the answer names: with
// none (a deployment or this machine without IMAGE_HOST), pictures have no address and show empty.
import type { ActivityAnswer, ActivityKind } from '../shared/activity'
import type { DetailChange, DetailField, PictureCaption } from '../shared/details'
import { imageAddress, imageSrcSet, type ImageHost } from '../shared/images'
import type {
  ArticleBlock as BlockAnswer,
  ArticleCard as CardAnswer,
  FieldAnswer,
  LabelInUse as LabelAnswer,
  LabelledPicture,
  Picture,
  PictureAnswer,
  PictureDetails,
  PictureFile,
  Reading as ReadingAnswer,
} from '../shared/library'
import type { MyFieldAnswer } from '../shared/my-field'
import type { DrawAnswer } from '../shared/reading-mode'
import type { ArticleBlockData } from './design-system'

/** A picture as the screens draw it. */
export type LibraryImage = {
  id: number
  /** A middle size, 640 wide, for a plain <img>; '' without an image host. */
  src: string
  /** The smallest size, 320 wide, for thumbnails and the loader. */
  small: string
  /** The largest size the screens use, 1280 wide, for an article's pictures. */
  large: string
  /** Every size, for an <img> srcset; '' without an image host. */
  srcSet: string
  /** Height divided by width. */
  ratio: number
  /** The main colour, as #rrggbb, worked out when the picture was processed; '' if unknown. */
  tone: string
  title: string
  /** The creator. */
  source: string
  date: string
  location: string
  /** Where it came from: only ever an http or https address (the API checks), else ''. */
  href: string
  labels: string[]
}

export type LabelInUse = {
  label: string
  /** How many pictures carry it. */
  count: number
  /** Not open yet. */
  waiting: boolean
}

export type Reading = { id: string; author: string; when: string; likes: number; body: string; pinned: boolean }

export type OpenedImage = { image: LibraryImage; labels: LabelInUse[]; readings: Reading[] }

export type Article = {
  id: number
  /** Its cover at 640 wide for a card, 1280 for the article itself; null for a grey plate. */
  src: string | null
  large: string | null
  author: string
  category: string
  title: string
  subtitle: string
  date: string
}

export type FieldResult =
  /** labelIds: the labels the search found, by id, for a Reading Mode draw from this field. */
  | { kind: 'images'; labels: string[]; labelIds: number[]; images: LibraryImage[]; next: number | null }
  | { kind: 'waiting'; label: LabelInUse }
  | { kind: 'apart'; labels: string[] }
  | { kind: 'nothing'; term: string }
  | { kind: 'choose'; term: string; options: string[] }

const unknown = 'Unknown'
const noAddress = { src: '', small: '', large: '', srcSet: '' }

/** A file's addresses at the image host, or none. */
function addresses(host: ImageHost | null, file: PictureFile) {
  if (host === null) return noAddress
  try {
    return {
      src: imageAddress(host, file.key, file.version, 640),
      small: imageAddress(host, file.key, file.version, 320),
      large: imageAddress(host, file.key, file.version, 1280),
      srcSet: imageSrcSet(host, file.key, file.version),
    }
  } catch {
    return noAddress
  }
}

export function toImage(picture: Picture | LabelledPicture | PictureDetails, host: ImageHost | null): LibraryImage {
  return {
    id: picture.id,
    ...addresses(host, picture.file),
    ratio: picture.ratio,
    tone: picture.tone ?? '',
    title: picture.title ?? unknown,
    date: picture.year ?? unknown,
    source: 'creator' in picture ? (picture.creator ?? unknown) : '',
    location: 'location' in picture ? (picture.location ?? unknown) : '',
    href: 'link' in picture ? (picture.link ?? '') : '',
    labels: 'labels' in picture ? [...picture.labels] : [],
  }
}

/** A picture's details as an opened picture's caption shows them. */
export function captionOf(details: PictureCaption) {
  return {
    title: details.title ?? unknown,
    date: details.year ?? unknown,
    source: details.creator ?? unknown,
    location: details.location ?? unknown,
    href: details.link ?? '',
  }
}

export function toLabel(label: LabelAnswer): LabelInUse {
  return { label: label.text, count: label.images, waiting: !label.open }
}

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** When something was written, as people say it: today, yesterday, 3 days ago, last week… */
export function timeAgo(at: string, now: number): string {
  const then = Date.parse(at)
  if (Number.isNaN(then)) return ''
  const days = Math.floor((now - then) / 86_400_000)
  if (days < 1) return 'today'
  if (days < 7) return relative.format(-days, 'day')
  if (days < 30) return relative.format(-Math.floor(days / 7), 'week')
  if (days < 365) return relative.format(-Math.floor(days / 30), 'month')
  return relative.format(-Math.floor(days / 365), 'year')
}

export function toReading(reading: ReadingAnswer, now: number): Reading {
  return {
    id: String(reading.id),
    author: reading.author,
    when: timeAgo(reading.at, now),
    likes: reading.likes,
    body: reading.text,
    pinned: reading.pinned,
  }
}

/** An opened picture, its labels and its readings, in the API's order. */
export function toOpened(answer: PictureAnswer, now: number = Date.now()): OpenedImage {
  return {
    image: { ...toImage(answer.picture, answer.imageHost), labels: answer.labels.map((label) => label.text) },
    labels: answer.labels.map(toLabel),
    readings: answer.readings.map((reading) => toReading(reading, now)),
  }
}

const published = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' })

/** An article's date, as 1 October 2026. */
export function articleDate(at: string): string {
  const then = Date.parse(at)
  return Number.isNaN(then) ? '' : published.format(then)
}

export function toArticle(card: CardAnswer, host: ImageHost | null): Article {
  const cover = card.cover === null ? null : toImage(card.cover, host)
  return {
    id: card.id,
    src: cover?.src || null,
    large: cover?.large || null,
    author: card.author,
    category: card.category ?? '',
    title: card.title,
    subtitle: card.subtitle ?? '',
    date: articleDate(card.publishedAt),
  }
}

/** An article's body. A picture nobody may see any more is null: a grey plate. */
export function toArticleBody(blocks: readonly BlockAnswer[], host: ImageHost | null): ArticleBlockData[] {
  const large = (picture: Picture | null) => (picture === null ? null : toImage(picture, host).large || null)
  return blocks.map((block): ArticleBlockData => {
    switch (block.kind) {
      case 'p':
      case 'quote':
        return { kind: block.kind, text: block.text }
      case 'image':
        return { kind: 'image', src: large(block.picture), ...(block.caption === null ? {} : { caption: block.caption }) }
      case 'pair':
        return {
          kind: 'pair',
          srcs: [large(block.pictures[0]), large(block.pictures[1])],
          ...(block.caption === null ? {} : { caption: block.caption }),
        }
    }
  })
}

export function toFieldResult(answer: FieldAnswer): FieldResult {
  switch (answer.kind) {
    case 'pictures':
      return {
        kind: 'images',
        labels: answer.labels.map((label) => label.text),
        labelIds: answer.labels.map((label) => label.id),
        images: answer.pictures.map((picture) => toImage(picture, answer.imageHost)),
        next: answer.next,
      }
    case 'waiting':
      return { kind: 'waiting', label: toLabel(answer.label) }
    case 'apart':
      return { kind: 'apart', labels: answer.labels.map((label) => label.text) }
    case 'nothing':
      return { kind: 'nothing', term: answer.term }
    case 'choose':
      return { kind: 'choose', term: answer.term, options: answer.options.map((label) => label.text) }
  }
}

/** My field (pull request 22), drawn as a field is: there's no waiting label there. */
export function toMyFieldResult(answer: MyFieldAnswer): FieldResult {
  switch (answer.kind) {
    case 'pictures':
      return {
        kind: 'images',
        labels: answer.labels.map((label) => label.text),
        labelIds: answer.labels.map((label) => label.id),
        images: answer.pictures.map((picture) => toImage(picture, answer.imageHost)),
        next: answer.next,
      }
    case 'nothing':
      return { kind: 'nothing', term: answer.term }
    case 'choose':
      return { kind: 'choose', term: answer.term, options: answer.options.map((label) => label.text) }
  }
}

/** When a change happened, as people say it: just now, 5 minutes ago, 3 hours ago, then as timeAgo. */
export function changedAgo(at: string, now: number): string {
  const then = Date.parse(at)
  if (Number.isNaN(then)) return ''
  const minutes = Math.floor((now - then) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return relative.format(-minutes, 'minute')
  if (minutes < 24 * 60) return relative.format(-Math.floor(minutes / 60), 'hour')
  return timeAgo(at, now)
}

/** A change in Activity (pull request 22), as the panel and the history page draw it. */
export type ActivityRow = {
  /** Its place in Activity: for the next page, and for marking it seen. */
  key: string
  kind: ActivityKind
  picture: number
  /** The label added, for a label's row: what a flag on the row is about. */
  label: number | null
  /** The change to its details, for an edit's row: what a flag on the row is about. */
  edit: number | null
  /** The person looking may flag it: not their own change to the details. */
  canFlag: boolean
  src: string
  title: string
  /** Creator, year and location. */
  caption: string
  detail: string[]
  by: string
  when: string
  flagged: boolean
}

const detailNames: Readonly<Record<DetailField, string>> = { title: 'Title', creator: 'Creator', year: 'Year', location: 'Location', link: 'Link' }

/** One field an edit changed, as "Year: 1987 → 1988". */
function changeLine(change: DetailChange): string {
  const empty = change.field === 'link' ? 'none' : unknown
  return `${detailNames[change.field]}: ${change.from ?? empty} → ${change.to ?? empty}`
}

export function toActivityRows(answer: ActivityAnswer, now: number = Date.now()): ActivityRow[] {
  return answer.items.map((item) => {
    const image = toImage(item.picture, answer.imageHost)
    return {
      key: item.place,
      kind: item.kind,
      picture: item.picture.id,
      label: item.label === null ? null : item.label.id,
      edit: item.edit === null ? null : item.edit.id,
      canFlag: item.edit === null || !item.mine,
      src: image.small,
      title: image.title,
      caption: [image.source, image.date, image.location].join(' ; '),
      detail:
        item.edit !== null
          ? item.edit.changes.map(changeLine)
          : item.label === null
            ? item.labels.length > 0
              ? ['Labels: ' + item.labels.join(' · ')]
              : []
            : ['Label: ' + item.label.text],
      by: item.by,
      when: changedAgo(item.at, now),
      flagged: item.flagged,
    }
  })
}

/** A picture drawn for Reading Mode (pull request 22): as the screens draw it, and as an opened picture's answer, for Write. */
export type DrawnImage = { image: LibraryImage; cached: PictureAnswer }

export function toDrawn(answer: DrawAnswer): DrawnImage[] {
  return answer.pictures.map((picture) => {
    const { labels, ...details } = picture
    return {
      image: { ...toImage(details, answer.imageHost), labels: labels.map((label) => label.text) },
      cached: { imageHost: answer.imageHost, picture: details, labels, readings: [] },
    }
  })
}

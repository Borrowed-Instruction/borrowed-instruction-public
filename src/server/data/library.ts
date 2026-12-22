// The library as anyone sees it, for the read routes: pictures, labels in use, searches and an opened
// picture. Every function runs inside db.asAnonCached, as anon, so the database's policies decide
// what's visible: live, public pictures, and the live labels and readings on them. Each asks for
// named columns and returns named fields: never an account id, a status, a hash or a legal hold.
import {
  fieldPageSize,
  type CaptionField,
  type LabelInUse,
  type Picture,
  type PictureDetails,
  type Reading,
} from '../../shared/library.js'
import type { PictureCaption } from '../../shared/details.js'
import { searchForms } from '../../shared/normaliser.js'
import { sql, type Row, type Transaction } from '../db/database.js'

/** The most readings an opened picture's answer holds, so it stays small. */
export const maxReadingsShown = 300

// Postgres gives bigint and numeric as text; every id here fits a JavaScript number exactly.
const num = (value: unknown): number => Number(value)
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** A visible picture's row (from public.visible_images) as the screens see it. */
export function toPicture(row: Row): Picture {
  return {
    id: num(row.id),
    ratio: num(row.ratio),
    tone: text(row.tone),
    hue: row.hue === null || row.hue === undefined ? null : num(row.hue),
    title: text(row.title),
    year: text(row.year),
    file: { key: String(row.file_key), version: num(row.web_version) },
  }
}

/** A row from public.labels_in_use as the screens see it. */
export function toLabel(row: Row): LabelInUse {
  return {
    id: num(row.id),
    text: String(row.text),
    initials: text(row.initials),
    isSentence: row.is_sentence === true,
    images: num(row.image_count),
    open: row.is_open === true,
  }
}

/** Only an http or https address is ever sent as a link. */
export function webLink(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

const captionFields: readonly CaptionField[] = ['title', 'creator', 'year', 'location']

/** Every label in use, A→Z. */
export async function labelsInUse(tx: Transaction): Promise<LabelInUse[]> {
  const rows = await tx.query(sql`
    select l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open
    from public.labels_in_use as l
    order by l.text, l.id
  `)
  return rows.map(toLabel)
}

/** What one search term found. */
export type Resolved =
  | { readonly kind: 'label'; readonly label: LabelInUse }
  | { readonly kind: 'nothing' }
  | { readonly kind: 'choose'; readonly options: LabelInUse[] }

/**
 * Each term to a label in use, in this order: the term as a label is saved, then another spelling of
 * it (label_aliases), then the normaliser's form and its other spelling, then a sentence's initials. A
 * word label always wins over initials; initials that match several sentences ask which. A label only
 * hidden pictures carry isn't in use, so it isn't found, as if it didn't exist.
 */
export async function resolveTerms(tx: Transaction, terms: readonly string[]): Promise<Resolved[]> {
  const forms = terms.map(searchForms)
  const allForms = [...new Set(forms.flat())]
  const candidates = await tx.query(sql`
    select l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open,
           null::text as alias
    from public.labels_in_use as l
    where l.text = any(${allForms}::text[]) or (l.is_sentence and l.initials = any(${terms}::text[]))
    union all
    select l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open,
           a.alias
    from public.label_aliases as a
    join public.labels_in_use as l on l.id = a.label_id
    where a.alias = any(${allForms}::text[])
  `)
  const byText = new Map<string, LabelInUse>()
  const byAlias = new Map<string, LabelInUse>()
  for (const row of candidates) {
    if (typeof row.alias === 'string') byAlias.set(row.alias, toLabel(row))
    else byText.set(String(row.text), toLabel(row))
  }
  return terms.map((term, index): Resolved => {
    for (const form of forms[index] ?? []) {
      const found = byText.get(form) ?? byAlias.get(form)
      if (found !== undefined) return { kind: 'label', label: found }
    }
    const sentences = [...byText.values()]
      .filter((label) => label.isSentence && label.initials === term)
      .sort((a, b) => a.text.localeCompare(b.text))
    const [only] = sentences
    if (only !== undefined && sentences.length === 1) return { kind: 'label', label: only }
    if (sentences.length > 1) return { kind: 'choose', options: sentences }
    return { kind: 'nothing' }
  })
}

/**
 * One page of the pictures carrying every one of these labels, newest first, after `after` if given.
 * Answers one more than a page, so the caller knows whether there's another.
 */
export async function picturesWithEvery(
  tx: Transaction,
  labelIds: readonly number[],
  after: number | undefined,
): Promise<{ pictures: Picture[]; next: number | null }> {
  const ids = [...new Set(labelIds)]
  const rows = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version
    from public.visible_images as v
    where v.web_version is not null
      and v.id < coalesce(${after ?? null}::bigint, 9223372036854775807)
      and v.id in (
        select il.image_id
        from public.image_labels as il
        where il.status = 'live' and il.label_id = any(${ids}::bigint[])
        group by il.image_id
        having count(distinct il.label_id) = ${ids.length}
      )
    order by v.id desc
    limit ${fieldPageSize + 1}
  `)
  const pictures = rows.slice(0, fieldPageSize).map(toPicture)
  const last = pictures[pictures.length - 1]
  return { pictures, next: rows.length > fieldPageSize && last !== undefined ? last.id : null }
}

/** Visible pictures by id, for articles. Ids that aren't visible are left out. */
export async function picturesById(tx: Transaction, ids: readonly number[]): Promise<Map<number, Picture>> {
  const wanted = [...new Set(ids)]
  if (wanted.length === 0) return new Map()
  const rows = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version
    from public.visible_images as v
    where v.id = any(${wanted}::bigint[]) and v.web_version is not null
  `)
  return new Map(rows.map((row) => [num(row.id), toPicture(row)]))
}

/** Each picture's labels in use, A→Z, by picture id. */
export async function labelTextsOf(tx: Transaction, pictureIds: readonly number[]): Promise<Map<number, string[]>> {
  const wanted = [...new Set(pictureIds)]
  const texts = new Map<number, string[]>(wanted.map((id) => [id, []]))
  if (wanted.length === 0) return texts
  const rows = await tx.query(sql`
    select il.image_id, l.text
    from public.image_labels as il
    join public.labels_in_use as l on l.id = il.label_id
    where il.status = 'live' and il.image_id = any(${wanted}::bigint[])
    order by l.text
  `)
  for (const row of rows) texts.get(num(row.image_id))?.push(String(row.text))
  return texts
}

/**
 * A visible picture's row with its whole caption (v.creator, v.location, v.unknown and v.source_url as
 * well as toPicture's columns) as the screens see it.
 */
export function toPictureDetails(row: Row): PictureDetails {
  return { ...toPicture(row), ...toCaption(row) }
}

/** A picture's details from its row, with only a web address sent as a link. */
export function toCaption(row: Row): PictureCaption {
  const unknown = Array.isArray(row.unknown) ? row.unknown.filter((field): field is CaptionField => captionFields.includes(field)) : []
  return {
    title: text(row.title),
    creator: text(row.creator),
    year: text(row.year),
    location: text(row.location),
    unknown,
    link: webLink(row.source_url),
  }
}

/** An opened picture: its caption, its labels in use and its live readings. Null if it isn't visible. */
export async function openedPicture(
  tx: Transaction,
  id: number,
): Promise<{ picture: PictureDetails; labels: LabelInUse[]; readings: Reading[] } | null> {
  const [row] = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.creator, v.year, v.location, v.unknown, v.source_url,
           v.file_key, v.web_version
    from public.visible_images as v
    where v.id = ${id} and v.web_version is not null
  `)
  if (row === undefined) return null
  const picture = toPictureDetails(row)

  const labelRows = await tx.query(sql`
    select l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open
    from public.image_labels as il
    join public.labels_in_use as l on l.id = il.label_id
    where il.image_id = ${id} and il.status = 'live'
    order by l.text, l.id
  `)

  // Only readings whose author's account is still there: a deleted account's username isn't public.
  const readingRows = await tx.query(sql`
    select r.id, u.handle, r.text, r.like_count, r.created_at, (r.id = i.pinned_reading_id) as pinned
    from public.readings as r
    join public.users as u on u.id = r.author_id
    join public.images as i on i.id = r.image_id
    where r.image_id = ${id} and r.status = 'live' and r.visibility = 'public'
    order by (r.id = i.pinned_reading_id) desc nulls last, r.like_count desc, r.created_at, r.id
    limit ${maxReadingsShown}
  `)
  const readings = readingRows.map(
    (reading): Reading => ({
      id: num(reading.id),
      author: String(reading.handle),
      text: String(reading.text),
      likes: num(reading.like_count),
      at: new Date(reading.created_at as string | Date).toISOString(),
      pinned: reading.pinned === true,
    }),
  )
  return { picture, labels: labelRows.map(toLabel), readings }
}


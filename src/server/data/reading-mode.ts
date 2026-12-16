// Reading Mode (pull request 22): draws come only from private.draw_reading_pair, which picks live,
// public pictures, keeps to the draw limit and saves the draw for an hour as the proof for pairs. Runs
// as the person (db.asUser).
import type { LabelInUse } from '../../shared/library.js'
import type { DrawnPicture } from '../../shared/reading-mode.js'
import { sql, type Transaction } from '../db/database.js'
import { toLabel, toPictureDetails } from './library.js'

// Postgres gives bigint as text; every id here fits a JavaScript number exactly.
const num = (value: unknown): number => Number(value)

/**
 * Draws two pictures, or one beside `keep`, from the field's labels or the whole library. Null when the
 * library has too few. The kept picture comes first.
 */
export async function drawPair(
  tx: Transaction,
  labels: readonly number[],
  keep: number | undefined,
): Promise<{ ids: [number, number]; fromLibrary: boolean } | null> {
  const [row] = await tx.query(sql`
    select d.first_image, d.second_image, d.from_library
    from private.draw_reading_pair(${[...new Set(labels)]}::bigint[], ${keep ?? null}::bigint) as d
  `)
  if (row === undefined) return null
  return { ids: [num(row.first_image), num(row.second_image)], fromLibrary: row.from_library === true }
}

/** The drawn pictures, in the order asked for, with their labels in use, A→Z. Null if one can't be seen. */
export async function drawnPictures(tx: Transaction, ids: readonly number[]): Promise<DrawnPicture[] | null> {
  const rows = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.creator, v.year, v.location, v.unknown, v.source_url,
           v.file_key, v.web_version
    from public.visible_images as v
    where v.id = any(${[...ids]}::bigint[]) and v.web_version is not null
  `)
  const labelRows = await tx.query(sql`
    select il.image_id, l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open
    from public.image_labels as il
    join public.labels_in_use as l on l.id = il.label_id
    where il.status = 'live' and il.image_id = any(${[...ids]}::bigint[])
    order by l.text, l.id
  `)
  const labels = new Map<number, LabelInUse[]>()
  for (const row of labelRows) {
    const id = num(row.image_id)
    labels.set(id, [...(labels.get(id) ?? []), toLabel(row)])
  }
  const pictures: DrawnPicture[] = []
  for (const id of ids) {
    const row = rows.find((one) => num(one.id) === id)
    if (row === undefined) return null
    pictures.push({ ...toPictureDetails(row), labels: labels.get(id) ?? [] })
  }
  return pictures
}

/**
 * Records that something was written in Reading Mode while both pictures were on screen: the label
 * link or reading just saved, on `picture`, with `pairedWith` beside it. The database's rule decides:
 * a draw made for this person within the hour, of these two pictures, that counts for pairs. If it
 * says no, nothing is recorded and what was written stays saved: the refusal is kept inside a
 * savepoint. Answers whether the pair was recorded.
 */
export async function recordPair(
  tx: Transaction,
  picture: number,
  pairedWith: number,
  written: { readonly labelLink: number } | { readonly reading: number },
): Promise<boolean> {
  if (picture === pairedWith) return false
  const [a, b] = picture < pairedWith ? [picture, pairedWith] : [pairedWith, picture]
  await tx.query(sql`savepoint record_pair`)
  try {
    await tx.query(
      'labelLink' in written
        ? sql`insert into public.pair_events (image_a, image_b, image_label_id) values (${a}::bigint, ${b}::bigint, ${written.labelLink}::bigint)`
        : sql`insert into public.pair_events (image_a, image_b, reading_id) values (${a}::bigint, ${b}::bigint, ${written.reading}::bigint)`,
    )
  } catch (error) {
    const code = (error as { code?: unknown }).code
    // The rule's refusal; the other picture gone; the same thing paired already.
    if (code !== '42501' && code !== '23503' && code !== '23505') throw error
    await tx.query(sql`rollback to savepoint record_pair`)
    return false
  }
  await tx.query(sql`release savepoint record_pair`)
  return true
}

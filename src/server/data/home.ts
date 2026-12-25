// Home, as anyone sees it: the four rankings and the newest pictures. Runs inside db.asAnonCached, as
// anon, so only visible pictures and live labels count. The rankings' own rules live in the
// database's views: Most Readings (public.picture_readers) and Most Paired (public.pairs) count
// different people and leave out uploaders.
import type { LabelledPicture, LabelRank, Picture, PictureRank } from '../../shared/library.js'
import { sql, type Transaction } from '../db/database.js'
import { labelTextsOf, toLabel, toPicture } from './library.js'

/** Rows in each ranking. */
export const rankingSize = 10
/** Pictures shown with each of the fields carrying the most. */
export const picturesPerField = 12
/** The newest pictures, for Home's background, its picture game and the loader. */
export const newestPictures = 30

export type Rankings = {
  mostLabeled: PictureRank[]
  mostReadings: PictureRank[]
  mostPaired: PictureRank[]
  mostImages: LabelRank[]
  pictures: LabelledPicture[]
}

export async function homeRankings(tx: Transaction): Promise<Rankings> {
  const labeled = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version, v.label_count as n
    from public.visible_images as v
    where v.web_version is not null and v.label_count > 0
    order by v.label_count desc, v.created_at, v.id
    limit ${rankingSize}
  `)

  const read = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version, pr.readers as n
    from public.picture_readers as pr
    join public.visible_images as v on v.id = pr.image_id
    where v.web_version is not null
    order by pr.readers desc, v.created_at, v.id
    limit ${rankingSize}
  `)

  const paired = await tx.query(sql`
    select
      a.id as a_id, a.ratio as a_ratio, a.tone as a_tone, a.hue as a_hue, a.title as a_title, a.year as a_year,
      a.file_key as a_file_key, a.web_version as a_web_version,
      b.id as b_id, b.ratio as b_ratio, b.tone as b_tone, b.hue as b_hue, b.title as b_title, b.year as b_year,
      b.file_key as b_file_key, b.web_version as b_web_version,
      p.writers as n
    from public.pairs as p
    join public.visible_images as a on a.id = p.image_a
    join public.visible_images as b on b.id = p.image_b
    where a.web_version is not null and b.web_version is not null
    order by p.writers desc, p.image_a, p.image_b
    limit ${rankingSize}
  `)

  // The open fields carrying the most pictures, each with its newest few.
  const fields = await tx.query(sql`
    select l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open
    from public.labels_in_use as l
    where l.is_open
    order by l.image_count desc, l.text, l.id
    limit ${rankingSize}
  `)
  const fieldIds = fields.map((row) => Number(row.id))
  const fieldPictures = await tx.query(sql`
    select f.label_id, v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version
    from unnest(${fieldIds}::bigint[]) as f (label_id)
    cross join lateral (
      select v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version
      from public.image_labels as il
      join public.visible_images as v on v.id = il.image_id
      where il.label_id = f.label_id and il.status = 'live' and v.web_version is not null
      order by v.id desc
      limit ${picturesPerField}
    ) as v
  `)

  const newest = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version
    from public.visible_images as v
    where v.web_version is not null
    order by v.created_at desc, v.id desc
    limit ${newestPictures}
  `)

  const pairPicture = (row: Record<string, unknown>, side: 'a' | 'b'): Picture =>
    toPicture({
      id: row[`${side}_id`],
      ratio: row[`${side}_ratio`],
      tone: row[`${side}_tone`],
      hue: row[`${side}_hue`],
      title: row[`${side}_title`],
      year: row[`${side}_year`],
      file_key: row[`${side}_file_key`],
      web_version: row[`${side}_web_version`],
    })

  const rankedIds = [...labeled, ...read].map((row) => Number(row.id))
  const pairIds = paired.flatMap((row) => [Number(row.a_id), Number(row.b_id)])
  const newestIds = newest.map((row) => Number(row.id))
  const labelTexts = await labelTextsOf(tx, [...rankedIds, ...pairIds, ...newestIds])
  const withLabels = (picture: Picture): LabelledPicture => ({ ...picture, labels: labelTexts.get(picture.id) ?? [] })

  return {
    mostLabeled: labeled.map((row) => ({ pictures: [withLabels(toPicture(row))], n: Number(row.n) })),
    mostReadings: read.map((row) => ({ pictures: [withLabels(toPicture(row))], n: Number(row.n) })),
    mostPaired: paired.map((row) => ({
      pictures: [withLabels(pairPicture(row, 'a')), withLabels(pairPicture(row, 'b'))],
      n: Number(row.n),
    })),
    mostImages: fields.map((row) => ({
      label: toLabel(row),
      pictures: fieldPictures.filter((picture) => Number(picture.label_id) === Number(row.id)).map(toPicture),
    })),
    pictures: newest.map((row) => withLabels(toPicture(row))),
  }
}

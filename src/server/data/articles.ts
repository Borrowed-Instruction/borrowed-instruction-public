// Articles, as anyone sees them: published ones only (a policy), newest first. Sahor and Justin write
// them in Supabase's dashboard; nothing writes them through the API. A picture in an article, or its
// cover, shows only while it's visible; otherwise the block keeps its place with no picture.
import { articlesPageSize, type ArticleBlock, type ArticleCard, type Picture } from '../../shared/library.js'
import { sql, type Row, type Transaction } from '../db/database.js'
import { picturesById } from './library.js'

/** How many newest articles Home shows. */
export const homeArticles = 4

const optional = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function toCard(row: Row, pictures: ReadonlyMap<number, Picture>): ArticleCard {
  const cover = row.cover_image_id === null || row.cover_image_id === undefined ? null : Number(row.cover_image_id)
  return {
    id: Number(row.id),
    title: String(row.title),
    subtitle: optional(row.subtitle),
    category: optional(row.category),
    author: String(row.author_name),
    publishedAt: new Date(row.published_at as string | Date).toISOString(),
    cover: cover === null ? null : (pictures.get(cover) ?? null),
  }
}

/**
 * Published articles, newest first: a page of cards, after the article `after` if given. Also answers
 * the ids of every cover named, visible or not, so the route can tag its cached answer with them: a
 * cover hidden, or shown again, then deletes the answer.
 */
export async function articleCards(
  tx: Transaction,
  options: { after?: number; limit?: number } = {},
): Promise<{ articles: ArticleCard[]; next: number | null; pictureIds: number[] }> {
  const limit = options.limit ?? articlesPageSize
  // The page after an article starts where that article sits in the order. An `after` that isn't a
  // published article finds nothing, so the page is empty.
  const rows = await tx.query(sql`
    select a.id, a.title, a.subtitle, a.category, a.author_name, a.cover_image_id, a.published_at
    from public.articles as a
    where ${options.after ?? null}::bigint is null
       or (a.published_at, a.id) < (
         select c.published_at, c.id from public.articles as c where c.id = ${options.after ?? null}::bigint
       )
    order by a.published_at desc, a.id desc
    limit ${limit + 1}
  `)
  const page = rows.slice(0, limit)
  const coverIds = page.flatMap((row) =>
    row.cover_image_id === null || row.cover_image_id === undefined ? [] : [Number(row.cover_image_id)],
  )
  const covers = await picturesById(tx, coverIds)
  const articles = page.map((row) => toCard(row, covers))
  const last = articles[articles.length - 1]
  return { articles, next: rows.length > limit && last !== undefined ? last.id : null, pictureIds: [...new Set(coverIds)] }
}

/** The picture ids a stored article body names: in image and pair blocks. */
function bodyPictureIds(body: unknown): number[] {
  if (!Array.isArray(body)) return []
  return body.flatMap((block: unknown) => {
    if (typeof block !== 'object' || block === null) return []
    const b = block as Record<string, unknown>
    const ids = b.kind === 'image' ? [b.image_id] : b.kind === 'pair' && Array.isArray(b.image_ids) ? b.image_ids : []
    return ids.filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id))
  })
}

/** A stored block (checked by the database's private.article_body_ok) as the screens see it. */
function toBlock(block: unknown, pictures: ReadonlyMap<number, Picture>): ArticleBlock | null {
  if (typeof block !== 'object' || block === null) return null
  const b = block as Record<string, unknown>
  const picture = (id: unknown) => (typeof id === 'number' ? (pictures.get(id) ?? null) : null)
  if ((b.kind === 'p' || b.kind === 'quote') && typeof b.text === 'string') return { kind: b.kind, text: b.text }
  if (b.kind === 'image') return { kind: 'image', picture: picture(b.image_id), caption: optional(b.caption) }
  if (b.kind === 'pair' && Array.isArray(b.image_ids)) {
    return { kind: 'pair', pictures: [picture(b.image_ids[0]), picture(b.image_ids[1])], caption: optional(b.caption) }
  }
  return null
}

/**
 * One published article, with its body, or null. Also answers the ids of every picture it names,
 * visible or not, so the route can tag its cached answer with them: a picture hidden, or shown again,
 * then deletes the answer.
 */
export async function oneArticle(
  tx: Transaction,
  id: number,
): Promise<{ article: ArticleCard & { body: ArticleBlock[] }; pictureIds: number[] } | null> {
  const [row] = await tx.query(sql`
    select a.id, a.title, a.subtitle, a.category, a.author_name, a.cover_image_id, a.published_at, a.body
    from public.articles as a
    where a.id = ${id}
  `)
  if (row === undefined) return null
  const cover = row.cover_image_id === null || row.cover_image_id === undefined ? [] : [Number(row.cover_image_id)]
  const named = [...new Set([...cover, ...bodyPictureIds(row.body)])]
  const pictures = await picturesById(tx, named)
  const body = Array.isArray(row.body) ? row.body.flatMap((block: unknown) => toBlock(block, pictures) ?? []) : []
  return { article: { ...toCard(row, pictures), body }, pictureIds: named }
}

// My field (pull request 22): the signed-in person's saved pictures. Runs as the person (db.asUser):
// the saves policy shows each person only their own saves, and only of live, public pictures, so a
// hidden picture drops out and comes back if it's restored. The person's id is named in the query too.
import { fieldPageSize, type Picture } from '../../shared/library.js'
import { sql, type Transaction } from '../db/database.js'
import { toPicture } from './library.js'

/**
 * One page of the caller's saved pictures carrying every one of these labels (all of them for none),
 * newest saved first, after the save of `after` if given. A page after a picture they've since
 * unsaved is empty. Answers one more than a page, so the caller knows whether there's another.
 */
export async function mySavedPictures(
  tx: Transaction,
  labelIds: readonly number[],
  after: number | undefined,
): Promise<{ pictures: Picture[]; next: number | null }> {
  const ids = [...new Set(labelIds)]
  const rows = await tx.query(sql`
    select v.id, v.ratio, v.tone, v.hue, v.title, v.year, v.file_key, v.web_version
    from public.saves as s
    join public.visible_images as v on v.id = s.image_id
    where s.user_id = (select auth.uid())
      and v.web_version is not null
      and (
        ${after ?? null}::bigint is null
        or (s.created_at, s.image_id) < (
          select b.created_at, b.image_id from public.saves as b
          where b.user_id = (select auth.uid()) and b.image_id = ${after ?? null}::bigint
        )
      )
      and (
        ${ids.length} = 0
        or v.id in (
          select il.image_id
          from public.image_labels as il
          where il.status = 'live' and il.label_id = any(${ids}::bigint[])
          group by il.image_id
          having count(distinct il.label_id) = ${ids.length}
        )
      )
    order by s.created_at desc, s.image_id desc
    limit ${fieldPageSize + 1}
  `)
  const pictures = rows.slice(0, fieldPageSize).map(toPicture)
  const last = pictures[pictures.length - 1]
  return { pictures, next: rows.length > fieldPageSize && last !== undefined ? last.id : null }
}

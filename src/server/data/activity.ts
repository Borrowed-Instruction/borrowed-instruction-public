// Activity (pull request 22): the public.activity view as a signed-in person reads it (db.asUser).
// The view reads only live rows on live, public pictures, so it follows visibility by itself; it's
// never stored. People appear only as usernames. Each person reads only their own flags and their own
// "seen until" (the policies).
import { activityUnseenMost, type ActivityItem, type ActivityKind, type ActivityPlace, placeText } from '../../shared/activity.js'
import { sql, type Transaction } from '../db/database.js'
import { labelTextsOf, toPictureDetails } from './library.js'

// Postgres gives bigint as text; every id here fits a JavaScript number exactly.
const num = (value: unknown): number => Number(value)

/**
 * Activity's rows before `before` (or the newest), newest first: at most `limit`, and whether there's
 * more. Rows whose picture has no web sizes yet are left out, as everywhere.
 */
export async function activityRows(
  tx: Transaction,
  before: ActivityPlace | undefined,
  limit: number,
): Promise<{ items: ActivityItem[]; next: string | null }> {
  const rows = await tx.query(sql`
    with rows as (
      select a.kind, a.image_id, a.image_label_id, a.label_id, a.done_by, a.happened_at,
             floor(extract(epoch from a.happened_at) * 1000000)::bigint as micros,
             coalesce(a.image_label_id, a.image_id) as item_id
      from public.activity as a
    )
    select r.kind, r.image_label_id, r.label_id, r.micros::text as micros, r.item_id, r.happened_at,
           u.handle, l.text as label_text,
           v.id, v.ratio, v.tone, v.hue, v.title, v.creator, v.year, v.location, v.unknown, v.source_url,
           v.file_key, v.web_version,
           exists (
             select 1 from public.reports as f
             where f.status = 'open'
               and (
                 (r.kind = 'upload' and f.target_type = 'image' and f.target_id = r.image_id)
                 or (r.kind = 'label' and f.target_type = 'image_label' and f.target_id = r.image_label_id)
               )
           ) as flagged
    from rows as r
    join public.users as u on u.id = r.done_by
    join public.visible_images as v on v.id = r.image_id
    left join public.labels as l on l.id = r.label_id
    where v.web_version is not null
      and (
        ${before?.micros ?? null}::bigint is null
        or (r.micros, r.kind, r.item_id) < (${before?.micros ?? null}::bigint, ${before?.kind ?? null}::text, ${before?.id ?? null}::bigint)
      )
    order by r.micros desc, r.kind desc, r.item_id desc
    limit ${limit + 1}
  `)
  const shown = rows.slice(0, limit)
  const uploads = shown.filter((row) => row.kind === 'upload').map((row) => num(row.id))
  const labels = await labelTextsOf(tx, uploads)
  const items = shown.map((row): ActivityItem => {
    const kind: ActivityKind = row.kind === 'label' ? 'label' : 'upload'
    const picture = toPictureDetails(row)
    return {
      place: placeText({ micros: String(row.micros), kind, id: num(row.item_id) }),
      kind,
      picture,
      label: kind === 'label' ? { id: num(row.label_id), text: String(row.label_text) } : null,
      labels: kind === 'upload' ? (labels.get(picture.id) ?? []) : [],
      by: String(row.handle),
      at: new Date(row.happened_at as string | Date).toISOString(),
      flagged: row.flagged === true,
    }
  })
  const last = items[items.length - 1]
  return { items, next: rows.length > limit && last !== undefined ? last.place : null }
}

/**
 * How many rows came after the caller's "seen until", their own left out, counted up to 99. Someone
 * who has never opened Activity counts everything.
 */
export async function unseenActivity(tx: Transaction): Promise<number> {
  const [row] = await tx.query<{ unseen: number }>(sql`
    select count(*)::int as unseen
    from (
      select 1
      from public.activity as a
      join public.users as u on u.id = a.done_by
      join public.visible_images as v on v.id = a.image_id
      where v.web_version is not null
        and a.done_by <> (select auth.uid())
        and a.happened_at > coalesce(
          (select s.seen_until from public.activity_reads as s where s.user_id = (select auth.uid())),
          '-infinity'::timestamptz
        )
      limit ${activityUnseenMost}
    ) as rows
  `)
  return row === undefined ? 0 : num(row.unseen)
}

/**
 * Marks Activity seen up to a row's time, never later than now and never earlier than it was. The
 * database refuses a time to come. When it wouldn't move, nothing is written, so asking again and
 * again costs a lookup and no new row version (the security review of pull request 22).
 */
export async function markActivitySeen(tx: Transaction, until: ActivityPlace): Promise<void> {
  await tx.query(sql`
    insert into public.activity_reads (seen_until)
    values (least('epoch'::timestamptz + ${until.micros}::bigint * interval '1 microsecond', now()))
    on conflict (user_id) do update
      set seen_until = excluded.seen_until
      where public.activity_reads.seen_until < excluded.seen_until
  `)
}

// Activity (pull request 22): the public.activity view as a signed-in person reads it (db.asUser).
// The view reads only live rows on live, public pictures, so it follows visibility by itself; it's
// never stored. People appear only as usernames. Each person reads only their own flags and their own
// "seen until" (the policies). A change to a picture's details (pull request 26) stays when its
// author's account is gone, without a name.
import { activityUnseenMost, type ActivityItem, type ActivityKind, type ActivityPlace, placeText } from '../../shared/activity.js'
import { detailFields, type DetailChange } from '../../shared/details.js'
import { sql, type Transaction } from '../db/database.js'
import { labelTextsOf, toPictureDetails } from './library.js'

// Postgres gives bigint as text; every id here fits a JavaScript number exactly.
const num = (value: unknown): number => Number(value)

/** What an edit changed, field by field, in the order the picture shows them. */
function changesOf(value: unknown): DetailChange[] {
  const changes = (typeof value === 'object' && value !== null ? value : {}) as Partial<Record<string, { from: unknown; to: unknown }>>
  const text = (side: unknown): string | null => (typeof side === 'string' ? side : null)
  return detailFields.flatMap((field) => {
    const change = changes[field]
    return change === undefined ? [] : [{ field, from: text(change.from), to: text(change.to) }]
  })
}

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
      select a.kind, a.image_id, a.image_label_id, a.label_id, a.image_edit_id, a.done_by, a.happened_at,
             floor(extract(epoch from a.happened_at) * 1000000)::bigint as micros,
             coalesce(a.image_edit_id, a.image_label_id, a.image_id) as item_id
      from public.activity as a
    )
    select r.kind, r.image_label_id, r.label_id, r.image_edit_id, r.micros::text as micros, r.item_id, r.happened_at,
           u.handle, l.text as label_text, e.changes, e.by_operator,
           (r.done_by = (select auth.uid())) as mine,
           v.id, v.ratio, v.tone, v.hue, v.title, v.creator, v.year, v.location, v.unknown, v.source_url,
           v.file_key, v.web_version,
           exists (
             select 1 from public.reports as f
             where f.status = 'open'
               and (
                 (r.kind = 'upload' and f.target_type = 'image' and f.target_id = r.image_id)
                 or (r.kind = 'label' and f.target_type = 'image_label' and f.target_id = r.image_label_id)
                 or (r.kind = 'edit' and f.target_type = 'image_edit' and f.target_id = r.image_edit_id)
               )
           ) as flagged
    from rows as r
    left join public.users as u on u.id = r.done_by
    join public.visible_images as v on v.id = r.image_id
    left join public.labels as l on l.id = r.label_id
    left join public.image_edits as e on e.id = r.image_edit_id
    where v.web_version is not null
      and (u.id is not null or r.kind = 'edit')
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
    const kind: ActivityKind = row.kind === 'label' || row.kind === 'edit' ? row.kind : 'upload'
    const picture = toPictureDetails(row)
    return {
      place: placeText({ micros: String(row.micros), kind, id: num(row.item_id) }),
      kind,
      picture,
      label: kind === 'label' ? { id: num(row.label_id), text: String(row.label_text) } : null,
      labels: kind === 'upload' ? (labels.get(picture.id) ?? []) : [],
      edit: kind === 'edit' ? { id: num(row.image_edit_id), changes: changesOf(row.changes) } : null,
      by: typeof row.handle === 'string' ? row.handle : typeof row.by_operator === 'string' ? row.by_operator : '',
      mine: row.mine === true,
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
      left join public.users as u on u.id = a.done_by
      join public.visible_images as v on v.id = a.image_id
      where v.web_version is not null
        and (u.id is not null or a.kind = 'edit')
        and a.done_by is distinct from (select auth.uid())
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

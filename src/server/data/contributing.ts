// What people do on an opened picture (pull request 21), each run as the person (db.asUser), so the
// database's policies and functions decide: whose it is, what's visible, and every limit. These pass
// values, read named fields, and say what happened; the routes turn that into answers.
//
// A moderator's or founder's policies let them read what's hidden, too, so every query here asks for
// what's live by name, and the library looks the same to them as to everyone.
//
// The API changes likes and saves only by adding or deleting the person's own rows, and never locks
// rows itself. Deleting goes through the database's own functions (delete_my_label,
// delete_my_reading, undo_delete_my_reading, delete_my_picture), which give the same answer whether
// something was erased or kept for a hold or a flag.
import type { FlagTarget, MyPictureAnswer } from '../../shared/contributing.js'
import type { DetailsToSave, PictureCaption } from '../../shared/details.js'
import type { LabelInUse, Reading } from '../../shared/library.js'
import type { UploadLabel } from '../../shared/uploads.js'
import { normaliserVersion } from '../../shared/normaliser.js'
import { sql, type Row, type Transaction } from '../db/database.js'
import { toCaption, toLabel } from './library.js'
import { recordPair } from './reading-mode.js'

// Postgres gives bigint as text; every id here fits a JavaScript number exactly.
const num = (value: unknown): number => Number(value)

function toReading(row: Row): Reading {
  return {
    id: num(row.id),
    author: String(row.handle),
    text: String(row.text),
    likes: num(row.like_count),
    at: new Date(row.created_at as string | Date).toISOString(),
    pinned: row.pinned === true,
  }
}

/** Whether the caller may see the picture now: live and public. */
export async function pictureIsVisible(tx: Transaction, picture: number): Promise<boolean> {
  const rows = await tx.query(sql`select v.id from public.visible_images as v where v.id = ${picture}::bigint`)
  return rows.length > 0
}

/** A picture's details now, or null if the caller can't see it. */
export async function pictureCaption(tx: Transaction, picture: number): Promise<PictureCaption | null> {
  const [row] = await tx.query(sql`
    select v.title, v.creator, v.year, v.location, v.unknown, v.source_url
    from public.visible_images as v
    where v.id = ${picture}::bigint
  `)
  return row === undefined ? null : toCaption(row)
}

/**
 * Saves a change to a picture's details, through private.edit_picture_details: anyone signed in may
 * change a live, public picture that isn't held, a limit counts each save, and only what changed is
 * written and kept in its history. 'gone' for a picture they can't change.
 */
export async function editDetails(tx: Transaction, picture: number, change: DetailsToSave): Promise<'saved' | 'unchanged' | 'gone'> {
  const [row] = await tx.query<{ answer: string }>(sql`
    select private.edit_picture_details(
      ${picture}::bigint, ${change.title}, ${change.creator}, ${change.year}, ${change.location}, ${change.link},
      ${change.unknown}::text[], ${change.removeLink}
    ) as answer
  `)
  if (row?.answer !== 'saved' && row?.answer !== 'unchanged' && row?.answer !== 'gone') {
    throw new Error('The database answered something unexpected.')
  }
  return row.answer
}

/** What the caller has done on a picture they can see, or null if they can't see it. */
export async function myPicture(tx: Transaction, picture: number): Promise<MyPictureAnswer | null> {
  const [found] = await tx.query<{ mine: boolean }>(sql`
    select (v.uploaded_by = (select auth.uid())) as mine
    from public.visible_images as v
    where v.id = ${picture}::bigint
  `)
  if (found === undefined) return null
  const details = await pictureCaption(tx, picture)
  if (details === null) return null

  // Saves and flags: each person reads only their own (the policies); the person's id is named too.
  const [saved] = await tx.query(sql`
    select s.image_id from public.saves as s
    where s.image_id = ${picture}::bigint and s.user_id = (select auth.uid())
  `)
  const [flagged] = await tx.query(sql`
    select f.id from public.reports as f
    where f.target_type = 'image' and f.target_id = ${picture}::bigint and f.status = 'open'
  `)
  const labelRows = await tx.query(sql`
    select l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open
    from public.image_labels as il
    join public.labels_in_use as l on l.id = il.label_id
    where il.image_id = ${picture}::bigint and il.status = 'live' and il.added_by = (select auth.uid())
    order by l.text, l.id
  `)
  const readingRows = await tx.query(sql`
    select r.id, u.handle, r.text, r.like_count, r.created_at, (r.id = i.pinned_reading_id) as pinned
    from public.readings as r
    join public.users as u on u.id = r.author_id
    join public.images as i on i.id = r.image_id
    where r.image_id = ${picture}::bigint and r.status = 'live' and r.visibility = 'public' and r.author_id = (select auth.uid())
    order by r.created_at, r.id
  `)
  const likedRows = await tx.query<{ reading_id: string }>(sql`
    select rl.reading_id
    from public.reading_likes as rl
    join public.readings as r on r.id = rl.reading_id
    where r.image_id = ${picture}::bigint and r.status = 'live' and r.visibility = 'public' and rl.user_id = (select auth.uid())
    order by rl.reading_id
  `)
  const requestedRows = await tx.query<{ label_id: string }>(sql`
    select distinct il.label_id
    from public.label_removal_requests as rr
    join public.image_labels as il on il.id = rr.image_label_id
    where rr.status = 'open' and il.image_id = ${picture}::bigint and il.status = 'live'
    order by il.label_id
  `)
  const flaggedReadingRows = await tx.query<{ reading_id: string }>(sql`
    select f.target_id as reading_id
    from public.reports as f
    join public.readings as r on r.id = f.target_id
    where f.target_type = 'reading' and f.status = 'open' and r.image_id = ${picture}::bigint
      and r.status = 'live' and r.visibility = 'public'
    order by f.target_id
  `)
  return {
    uploadedByMe: found.mine === true,
    saved: saved !== undefined,
    flagged: flagged !== undefined,
    myLabels: labelRows.map(toLabel),
    myReadings: readingRows.map(toReading),
    liked: likedRows.map((row) => num(row.reading_id)),
    removalRequested: requestedRows.map((row) => num(row.label_id)),
    flaggedReadings: flaggedReadingRows.map((row) => num(row.reading_id)),
    details,
  }
}

/** A label in use, as everyone will see it, or null if it isn't in use. */
async function labelInUse(tx: Transaction, label: number): Promise<LabelInUse | null> {
  const [row] = await tx.query(sql`
    select l.id, l.text, l.initials, l.is_sentence, l.image_count, l.is_open
    from public.labels_in_use as l where l.id = ${label}::bigint
  `)
  return row === undefined ? null : toLabel(row)
}

/**
 * The label a typed label stands for: through another spelling (an alias, which a merged label
 * leaves), or the label with that text; a new label is made. Null for a label nobody may add now (a
 * hidden or removed one), without saying why, as an upload passes one over.
 */
async function labelFor(tx: Transaction, text: string): Promise<number | null> {
  const [alias] = await tx.query<{ label_id: string }>(sql`
    select a.label_id
    from public.label_aliases as a
    join public.labels as l on l.id = a.label_id
    where a.alias = ${text} and l.status = 'live'
  `)
  if (alias !== undefined) return num(alias.label_id)
  const [made] = await tx.query<{ id: string }>(
    sql`insert into public.labels (text) values (${text}) on conflict (text) do nothing returning id`,
  )
  if (made !== undefined) return num(made.id)
  // Someone has it already. A moderator may read hidden labels too, so the query asks for a live one.
  const [live] = await tx.query<{ id: string }>(sql`select l.id from public.labels as l where l.text = ${text} and l.status = 'live'`)
  return live === undefined ? null : num(live.id)
}

export type AddedLabel =
  | { readonly kind: 'gone' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'done'; readonly outcome: 'added' | 'waiting' | 'opened' | 'already'; readonly label: LabelInUse }

/**
 * Adds a label to a picture, as the person, through the policies: a live, public picture, a live
 * label, the label limit (a trigger). Says whether its field was open already, is still waiting, or
 * opened now. Given in Reading Mode, `pairedWith` is the picture beside it: a label the picture
 * already carried records no pair.
 */
export async function addLabel(tx: Transaction, picture: number, typed: UploadLabel, pairedWith?: number): Promise<AddedLabel> {
  if (!(await pictureIsVisible(tx, picture))) return { kind: 'gone' }
  const label = await labelFor(tx, typed.text)
  if (label === null) return { kind: 'refused' }

  const [already] = await tx.query(sql`
    select il.id from public.image_labels as il
    where il.image_id = ${picture}::bigint and il.label_id = ${label}::bigint and il.status = 'live'
  `)
  if (already === undefined) {
    const [before] = await tx.query<{ open: boolean }>(sql`select public.label_is_open(${label}::bigint) as open`)
    const [added] = await tx.query(sql`
      insert into public.image_labels (image_id, label_id, raw_text, normaliser_version, context)
      values (${picture}::bigint, ${label}::bigint, ${typed.raw}, ${normaliserVersion}, 'image')
      on conflict (image_id, label_id) where status = 'live' do nothing
      returning id
    `)
    if (added !== undefined) {
      // Written in Reading Mode: the pair is recorded if the database's rule allows it.
      if (pairedWith !== undefined) await recordPair(tx, picture, pairedWith, { labelLink: num(added.id) })
      const now = await labelInUse(tx, label)
      if (now === null) return { kind: 'refused' }
      const outcome = before?.open === true ? 'added' : now.open ? 'opened' : 'waiting'
      return { kind: 'done', outcome, label: now }
    }
  }
  const now = await labelInUse(tx, label)
  return now === null ? { kind: 'refused' } : { kind: 'done', outcome: 'already', label: now }
}

/** Deletes the caller's own label from a picture. False if there's none to delete. */
export async function deleteMyLabel(tx: Transaction, picture: number, label: number): Promise<boolean> {
  const [row] = await tx.query<{ deleted: boolean }>(
    sql`select private.delete_my_label(${picture}::bigint, ${label}::bigint) as deleted`,
  )
  return row?.deleted === true
}

/**
 * Asks for someone else's label to come off a picture, with a reason. Asking twice changes nothing.
 * 'gone': no such label on a picture the caller may see. 'mine': it's the caller's own label.
 */
export async function askForRemoval(tx: Transaction, picture: number, label: number, reason: string): Promise<'requested' | 'gone' | 'mine'> {
  const [link] = await tx.query<{ id: string; mine: boolean }>(sql`
    select il.id, (il.added_by = (select auth.uid())) as mine
    from public.image_labels as il
    where il.image_id = ${picture}::bigint and il.label_id = ${label}::bigint and il.status = 'live'
  `)
  if (link === undefined || !(await pictureIsVisible(tx, picture))) return 'gone'
  if (link.mine) return 'mine'
  const [open] = await tx.query(sql`
    select rr.id from public.label_removal_requests as rr
    where rr.image_label_id = ${link.id}::bigint and rr.status = 'open'
  `)
  if (open === undefined) {
    await tx.query(sql`
      insert into public.label_removal_requests (image_label_id, reason) values (${link.id}::bigint, ${reason})
    `)
  }
  return 'requested'
}

/**
 * Leaves a reading on a picture, as the person. Null if the picture isn't one they may see. Written in
 * Reading Mode, `pairedWith` is the picture beside it.
 */
export async function writeReading(tx: Transaction, picture: number, text: string, pairedWith?: number): Promise<Reading | null> {
  if (!(await pictureIsVisible(tx, picture))) return null
  const [row] = await tx.query(sql`
    insert into public.readings (image_id, text) values (${picture}::bigint, ${text})
    returning id, text, like_count, created_at
  `)
  const [me] = await tx.query<{ handle: string }>(sql`select u.handle from public.users as u where u.id = (select auth.uid())`)
  if (row === undefined || me === undefined) throw new Error('The database answered something unexpected.')
  if (pairedWith !== undefined) await recordPair(tx, picture, pairedWith, { reading: num(row.id) })
  return toReading({ ...row, handle: me.handle, pinned: false })
}

/** Deletes the caller's own reading (Undo for a few seconds). False if there's none to delete. */
export async function deleteMyReading(tx: Transaction, reading: number): Promise<boolean> {
  const [row] = await tx.query<{ deleted: boolean }>(sql`select private.delete_my_reading(${reading}::bigint) as deleted`)
  return row?.deleted === true
}

/** Brings back the caller's reading, inside Undo's few seconds. False once they've run out. */
export async function restoreMyReading(tx: Transaction, reading: number): Promise<boolean> {
  const [row] = await tx.query<{ restored: boolean }>(sql`select private.undo_delete_my_reading(${reading}::bigint) as restored`)
  return row?.restored === true
}

/** A reading's like count, or null if the caller can't see it. */
async function likesOf(tx: Transaction, reading: number): Promise<number | null> {
  const [row] = await tx.query<{ like_count: number }>(sql`
    select r.like_count from public.readings as r
    join public.visible_images as v on v.id = r.image_id
    where r.id = ${reading}::bigint and r.status = 'live' and r.visibility = 'public'
  `)
  return row === undefined ? null : num(row.like_count)
}

export type Liked = { readonly kind: 'gone' } | { readonly kind: 'refused' } | { readonly kind: 'done'; readonly liked: boolean; readonly likes: number }

/**
 * Likes or unlikes a reading, by adding or deleting the caller's own row. Liking twice changes
 * nothing. Refused for the caller's own reading, or one on a picture they uploaded (the policies).
 */
export async function setLike(tx: Transaction, reading: number, like: boolean): Promise<Liked> {
  if ((await likesOf(tx, reading)) === null) return { kind: 'gone' }
  if (like) {
    const [has] = await tx.query(sql`
      select rl.reading_id from public.reading_likes as rl
      where rl.reading_id = ${reading}::bigint and rl.user_id = (select auth.uid())
    `)
    if (has === undefined) {
      const [allowed] = await tx.query<{ ok: boolean }>(sql`
        select (r.author_id <> (select auth.uid()) and v.uploaded_by <> (select auth.uid())) as ok
        from public.readings as r
        join public.visible_images as v on v.id = r.image_id
        where r.id = ${reading}::bigint
      `)
      if (allowed?.ok !== true) return { kind: 'refused' }
      await tx.query(sql`insert into public.reading_likes (reading_id) values (${reading}::bigint) on conflict do nothing`)
    }
  } else {
    await tx.query(sql`
      delete from public.reading_likes where reading_id = ${reading}::bigint and user_id = (select auth.uid())
    `)
  }
  const likes = await likesOf(tx, reading)
  return likes === null ? { kind: 'gone' } : { kind: 'done', liked: like, likes }
}

/** Saves or unsaves a picture, by adding or deleting the caller's own row. False if they can't see it. */
export async function setSaved(tx: Transaction, picture: number, save: boolean): Promise<boolean> {
  if (!(await pictureIsVisible(tx, picture))) return false
  if (save) {
    await tx.query(sql`insert into public.saves (image_id) values (${picture}::bigint) on conflict do nothing`)
  } else {
    await tx.query(sql`delete from public.saves where image_id = ${picture}::bigint and user_id = (select auth.uid())`)
  }
  return true
}

type Flagged = { readonly type: 'image' | 'image_label' | 'reading' | 'image_edit'; readonly id: number }

/**
 * The thing on a picture to flag, or null if there's no such thing on it that the caller may flag:
 * their own reading or change isn't theirs to flag, and a hidden change can't be seen.
 */
async function flagTarget(tx: Transaction, picture: number, what: FlagTarget): Promise<Flagged | null> {
  if (what.label !== undefined) {
    const [link] = await tx.query<{ id: string }>(sql`
      select il.id from public.image_labels as il
      where il.image_id = ${picture}::bigint and il.label_id = ${what.label}::bigint and il.status = 'live'
    `)
    return link === undefined ? null : { type: 'image_label', id: num(link.id) }
  }
  if (what.reading !== undefined) {
    const [reading] = await tx.query<{ id: string }>(sql`
      select r.id from public.readings as r
      where r.id = ${what.reading}::bigint and r.image_id = ${picture}::bigint and r.status = 'live'
        and r.visibility = 'public' and r.author_id <> (select auth.uid())
    `)
    return reading === undefined ? null : { type: 'reading', id: num(reading.id) }
  }
  if (what.edit !== undefined) {
    const [change] = await tx.query<{ id: string }>(sql`
      select e.id from public.image_edits as e
      where e.id = ${what.edit}::bigint and e.image_id = ${picture}::bigint
        and e.edited_by is distinct from (select auth.uid())
    `)
    return change === undefined ? null : { type: 'image_edit', id: num(change.id) }
  }
  return { type: 'image', id: picture }
}

/**
 * Flags a picture, or a label, a reading or a change to its details on one, with a reason. Flagging
 * something twice while the first is open changes nothing. False if there's no such thing the caller
 * may see.
 */
export async function flag(tx: Transaction, picture: number, what: FlagTarget, reason: string): Promise<boolean> {
  if (!(await pictureIsVisible(tx, picture))) return false
  const target = await flagTarget(tx, picture, what)
  if (target === null) return false
  const [open] = await tx.query(sql`
    select f.id from public.reports as f
    where f.target_type = ${target.type} and f.target_id = ${target.id}::bigint and f.status = 'open'
  `)
  if (open === undefined) {
    await tx.query(sql`
      insert into public.reports (target_type, target_id, reason) values (${target.type}, ${target.id}::bigint, ${reason})
    `)
  }
  return true
}

/** Deletes the caller's own picture, with everything on it. False if there's none to delete. */
export async function deleteMyPicture(tx: Transaction, picture: number): Promise<boolean> {
  const [row] = await tx.query<{ deleted: boolean }>(sql`select private.delete_my_picture(${picture}::bigint) as deleted`)
  return row?.deleted === true
}

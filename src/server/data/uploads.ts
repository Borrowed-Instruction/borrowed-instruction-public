// An upload's steps, each one of the database's own functions (supabase/migrations/…_uploads.sql), run
// as the caller. The database checks the caller is an active curator and the draft is theirs, and
// keeps every limit; these only pass values and read named fields. Ids travel as strings (bigint).
import type { ImageType, Limits } from '../../../processor/src/contract.js'
import type { UploadLabel } from '../../shared/uploads.js'
import { sql, type Transaction } from '../db/database.js'

/** The database's refusals the upload routes answer in words: its own messages, written for people. */
export const uploadRefusals = {
  notThere: 'BI404',
  outOfOrder: 'BI409',
  paused: 'BI503',
  tooMany: 'BI429',
  invalid: '22023',
  notAllowed: '42501',
} as const

export type Verdict = { readonly verdict: 'none' | 'duplicate' | 'blocked'; readonly duplicateOf: string | null }
export type State = { readonly state: 'waiting' | 'live' | 'duplicate' | 'blocked'; readonly duplicateOf: string | null }

const verdicts = ['none', 'duplicate', 'blocked'] as const
const states = ['waiting', 'live', 'duplicate', 'blocked'] as const

function oneOf<T extends string>(allowed: readonly T[], value: unknown): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw new Error('The database answered something unexpected.')
  return value as T
}

const idOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))

/** Starts a draft: its id and its new file key. */
export async function startUpload(tx: Transaction, type: ImageType, visitorAddress: string | null): Promise<{ id: string; key: string }> {
  const [row] = await tx.query<{ upload_id: string; file_key: string }>(
    sql`select upload_id, file_key from private.start_upload(${type}, ${visitorAddress}::inet)`,
  )
  if (row === undefined || !/^[0-9a-f]{32}$/.test(row.file_key)) throw new Error('The database answered something unexpected.')
  return { id: String(row.upload_id), key: row.file_key }
}

/**
 * Claims one of a draft's three tries at being checked, and answers its file key. Commit before calling
 * the processor, so the try counts even if the processor fails. Refuses anyone else's draft, one
 * already checked, and a fourth try.
 */
export async function beginCheck(tx: Transaction, id: string): Promise<{ key: string }> {
  const [row] = await tx.query<{ file_key: string }>(sql`select file_key from private.begin_upload_check(${id}::bigint)`)
  if (row === undefined || !/^[0-9a-f]{32}$/.test(row.file_key)) throw new Error('The database answered something unexpected.')
  return { key: row.file_key }
}

/** The upload limits the processor checks against: the database's settings, readable by curators. */
export async function uploadLimits(tx: Transaction): Promise<Limits> {
  const rows = await tx.query<{ key: string; value: unknown }>(
    sql`select key, value from public.settings where key in ('upload_max_bytes', 'upload_max_pixels', 'upload_max_frames')`,
  )
  const number = (key: string) => {
    const value = Number(rows.find((row) => row.key === key)?.value)
    if (!Number.isInteger(value) || value < 1) throw new Error(`The setting ${key} isn't a whole number.`)
    return value
  }
  return { bytes: number('upload_max_bytes'), pixels: number('upload_max_pixels'), frames: number('upload_max_frames') }
}

/** The duplicate check, with the processor's hashes (hex). Counts toward the caller's limit. */
export async function recordCheck(tx: Transaction, id: string, phash: string, pdq: string): Promise<Verdict> {
  if (!/^[0-9a-f]{16}$/.test(phash) || !/^[0-9a-f]{64}$/.test(pdq)) throw new Error('Those aren\'t the processor\'s hashes.')
  const [row] = await tx.query<{ verdict: string; duplicate_of: unknown }>(
    sql`select verdict, duplicate_of from private.record_upload_check(${id}::bigint, ('x' || ${phash})::bit(64), ('x' || ${pdq})::bit(256))`,
  )
  return { verdict: oneOf(verdicts, row?.verdict), duplicateOf: idOrNull(row?.duplicate_of) }
}

export type StoredFiles = {
  readonly type: ImageType
  readonly width: number
  readonly height: number
  readonly bytes: number
  readonly webVersion: number
  readonly tone: string
  readonly hue: number
}

/** What the processor made. Live at once if the details are already saved. */
export async function saveFiles(tx: Transaction, id: string, files: StoredFiles): Promise<State> {
  const [row] = await tx.query<{ state: string; duplicate_of: unknown }>(
    sql`select state, duplicate_of from private.save_upload_files(
      ${id}::bigint, ${files.type}, ${files.width}::integer, ${files.height}::integer, ${files.bytes}::bigint,
      ${files.webVersion}::smallint, ${files.tone}, ${files.hue}::smallint)`,
  )
  return { state: oneOf(states, row?.state), duplicateOf: idOrNull(row?.duplicate_of) }
}

export type Caption = {
  readonly title: string | null
  readonly creator: string | null
  readonly year: string | null
  readonly location: string | null
  readonly unknown: readonly string[]
  readonly link: string | null
}

/** The caption and the labels. Live at once if the files are already made. */
export async function saveDetails(
  tx: Transaction,
  id: string,
  caption: Caption,
  labels: readonly UploadLabel[],
  normaliserVersion: number,
): Promise<State> {
  const given = JSON.stringify(labels.map((label) => ({ text: label.text, raw: label.raw })))
  const [row] = await tx.query<{ state: string; duplicate_of: unknown }>(
    sql`select state, duplicate_of from private.save_upload_details(
      ${id}::bigint, ${caption.title}, ${caption.creator}, ${caption.year}, ${caption.location},
      ${[...caption.unknown]}::text[], ${caption.link}, ${given}::jsonb, ${normaliserVersion}::smallint)`,
  )
  return { state: oneOf(states, row?.state), duplicateOf: idOrNull(row?.duplicate_of) }
}

/**
 * How the caller's own upload stands: `waiting` while it's being made, `live` once it's in the library,
 * `gone` for anything else (its files failed, it was closed or swept, it was taken down, or it isn't
 * theirs). Row-level security answers too: a person sees only their own unfinished pictures.
 */
export async function uploadStatus(tx: Transaction, id: string): Promise<'waiting' | 'live' | 'gone'> {
  const [row] = await tx.query<{ status: string }>(
    sql`select i.status from public.images as i where i.id = ${id}::bigint and i.uploaded_by = (select auth.uid())`,
  )
  if (row?.status === 'processing') return 'waiting'
  if (row?.status === 'live') return 'live'
  return 'gone'
}

/** Ends the caller's own draft: closed (false), or the processor couldn't make it (true). */
export async function abandonUpload(tx: Transaction, id: string, failed: boolean): Promise<void> {
  await tx.query(sql`select private.abandon_upload(${id}::bigint, ${failed}) as ended`)
}

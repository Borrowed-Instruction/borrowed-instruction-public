// The caller's own account. Data functions take the request's transaction, ask for named columns
// and return named fields, never whole rows. The database decides who the caller is: these call
// functions that answer only about the session it has just checked itself.
import { accountSchema, type Account } from '../../shared/account.js'
import { sql, type Transaction } from '../db/database.js'

/** SQLSTATE the database uses for "too many new usernames today", drawn or typed. */
export const tooManyDraws = 'BI429'

/** SQLSTATE the database uses for "that username is taken, given up or kept back": one answer for all three. */
export const handleNotAvailable = 'BI409'

/** SQLSTATE the database uses for "too many codes today". */
export const tooManyCodes = 'BI429'

/**
 * The caller's username, role and status, whether they have two-factor sign-in, and whether their role
 * can be used now. Null if the database doesn't know a live session, or it still owes a code.
 */
export async function myAccount(tx: Transaction): Promise<Account | null> {
  const [row] = await tx.query(sql`select handle, role, status, two_factor, role_ready from private.my_account()`)
  if (row === undefined) return null
  return accountSchema.parse({
    handle: row.handle,
    role: row.role,
    status: row.status,
    twoFactor: row.two_factor,
    roleReady: row.role_ready,
  })
}

/**
 * Counts one try at a code from an authenticator app, before Supabase Auth is asked about it. The one
 * thing a session that still owes its code may do in the database. Throws past the day's limit.
 */
export async function countCodeTry(tx: Transaction): Promise<void> {
  await tx.query(sql`select private.spend_code_try()`)
}

/** Draws a new random username for the caller and retires the old one. */
export async function drawNewHandle(tx: Transaction): Promise<string> {
  const [row] = await tx.query<{ handle: string }>(sql`select private.draw_new_handle() as handle`)
  const handle = accountSchema.shape.handle.parse(row?.handle)
  return handle
}

/** Gives the caller the username they typed and retires the old one. The database checks it all again. */
export async function setMyHandle(tx: Transaction, wanted: string): Promise<string> {
  const [row] = await tx.query<{ handle: string }>(sql`select private.set_my_handle(${wanted}) as handle`)
  return accountSchema.shape.handle.parse(row?.handle)
}

/**
 * Whether the caller's session was made by an invite or reset link in the last hour, so may set a
 * password without the current one. The database reads Auth's own record of the session.
 */
export async function signedInByEmailLink(tx: Transaction): Promise<boolean> {
  const [row] = await tx.query<{ yes: boolean }>(sql`select private.signed_in_by_email_link() as yes`)
  return row?.yes === true
}

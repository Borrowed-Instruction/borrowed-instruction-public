// BI's API, as the screens call it: requests to BI's own address only (the page's own origin, under
// /api/), never following a redirect, with answers read as JSON in the shapes in src/shared. Reads are
// GET; writes (the account's, an upload's steps, and what people do on a picture) send JSON, a PUT's
// and a DELETE's too, which the API's cross-site check requires. The session lives in cookies the page can't read: nothing here holds a token. The browser
// decides nothing: it shows what the API answers. Nothing here is secret.
//
// The one exception (Sahor, 2026-12-06): sendFile PUTs an upload's file to the signed link the API
// answered, at R2's address for BI's account (uploadHosts), so the file never passes through the API.
// It goes nowhere else, carries no cookies or referrer, and follows no redirect.
import type { MeResponse, NewHandleResponse, TwoFactorResponse, TwoFactorSetup, UpdateMeInput, UpdateMeResponse } from '../shared/account'
import { readPlace, type ActivityAnswer, type ActivitySeenAnswer, activityPageSize, activityPanelSize } from '../shared/activity'
import type { ResetResponse, SignInResponse, SignOutResponse, emailLinkTypes } from '../shared/auth'
import type {
  AddLabelAnswer,
  DeletedAnswer,
  FlagAnswer,
  FlagTarget,
  LikeAnswer,
  MyPictureAnswer,
  ReadingAnswer,
  RemovalAnswer,
  RestoredAnswer,
  SaveAnswer,
} from '../shared/contributing'
import type { DefineResponse } from '../shared/definitions'
import type { EditDetailsAnswer, EditDetailsInput } from '../shared/details'
import type { MyFieldAnswer } from '../shared/my-field'
import type { DrawAnswer } from '../shared/reading-mode'
import {
  uploadHosts,
  type CheckUploadAnswer,
  type CompleteUploadAnswer,
  type CompleteUploadInput,
  type ImageType,
  type StartUploadAnswer,
  type UploadStatusAnswer,
} from '../shared/uploads'
import {
  searchQuery,
  type ArticleAnswer,
  type ArticlesAnswer,
  type FieldAnswer,
  type HomeAnswer,
  type LabelsAnswer,
  type PictureAnswer,
} from '../shared/library'

/** An answer that wasn't a success: its status, and the API's plain message. */
export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

type Fetch = (input: URL, init: RequestInit) => Promise<Response>

export type CallOptions = {
  readonly signal?: AbortSignal
  /** Lets the request finish after the page is left: for closing an upload as the page goes. */
  readonly keepalive?: boolean
  /** For tests: the page's origin, and fetch. */
  readonly origin?: string
  readonly fetch?: Fetch
}

/** An address under /api/ on the page's own origin. Throws for anything else. */
export function apiAddress(path: string, origin: string): URL {
  const url = new URL(path, origin)
  if (url.origin !== origin || !url.pathname.startsWith('/api/') || url.username !== '' || url.password !== '') {
    throw new Error('BI only calls its own API.')
  }
  return url
}

/** Reads one of the API's answers. */
export function getJson<T>(path: string, options: CallOptions = {}): Promise<T> {
  return call<T>('GET', path, undefined, options)
}

/** Sends a change to the API as JSON, and reads its answer. */
export function sendJson<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body: unknown, options: CallOptions = {}): Promise<T> {
  return call<T>(method, path, JSON.stringify(body ?? {}), options)
}

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body: string | undefined, options: CallOptions): Promise<T> {
  const url = apiAddress(path, options.origin ?? window.location.origin)
  const send: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  const response = await send(url, {
    method,
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body }),
    credentials: 'same-origin',
    redirect: 'error',
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.keepalive === true ? { keepalive: true } : {}),
  })
  const isJson = (response.headers.get('content-type') ?? '').startsWith('application/json')
  if (!response.ok) throw new ApiError(response.status, isJson ? await errorMessage(response) : 'The API didn\'t answer.')
  if (!isJson) throw new ApiError(response.status, 'The API\'s answer wasn\'t JSON.')
  return (await response.json()) as T
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json()
    const message = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined
    return typeof message === 'string' ? message : 'Something went wrong.'
  } catch {
    return 'Something went wrong.'
  }
}

/** An id as it goes into an address: a whole number from 1 up. */
function idPart(id: number): string {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('That isn\'t an id.')
  return String(id)
}

/** An upload's id, as the API answered it (a bigint, as text), as it goes into an address. */
function uploadPart(id: string): string {
  if (!/^[1-9][0-9]{0,17}$/.test(id)) throw new Error('That isn\'t an upload\'s id.')
  return id
}

/**
 * A signed link the API answered for an upload's file: https, at one of uploadHosts, and nothing else.
 * Throws for anything else, before anything is sent.
 */
export function uploadAddress(link: string): URL {
  const url = new URL(link)
  if (
    url.protocol !== 'https:' ||
    !(uploadHosts as readonly string[]).includes(url.hostname) ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new Error('BI sends files only to its own storage.')
  }
  return url
}

/**
 * Sends an upload's file to the signed link POST /api/uploads answered, with the type the link was
 * signed for (its size is signed too: the browser sends the file's own). The one call to anywhere but
 * BI's API: only to R2's address for BI's account, with no cookies, no referrer, and no redirects.
 */
export async function sendFile(link: string, file: Blob, contentType: ImageType, options: CallOptions = {}): Promise<void> {
  const url = uploadAddress(link)
  const send: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  const response = await send(url, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: file,
    mode: 'cors',
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    cache: 'no-store',
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  if (!response.ok) throw new ApiError(response.status, 'The picture couldn\'t be sent. Try adding it again.')
}

function query(values: Readonly<Record<string, string | number | null | undefined>>): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(values)) {
    if (value !== null && value !== undefined) params.set(name, String(value))
  }
  const text = params.toString()
  return text === '' ? '' : `?${text}`
}

/** The read routes (src/server/routes/library.ts) and the dictionary line. */
export const api = {
  labels: (options?: CallOptions) => getJson<LabelsAnswer>('/api/labels', options),
  /** A search: its terms are sent in one order, so the same search shares one cached answer. */
  field: (terms: readonly string[], after: number | null, options?: CallOptions) =>
    getJson<FieldAnswer>(`/api/field${query({ q: searchQuery([...terms]), after: after === null ? null : idPart(after) })}`, options),
  picture: (id: number, options?: CallOptions) => getJson<PictureAnswer>(`/api/images/${idPart(id)}`, options),
  home: (options?: CallOptions) => getJson<HomeAnswer>('/api/home', options),
  articles: (after: number | null, options?: CallOptions) =>
    getJson<ArticlesAnswer>(`/api/articles${query({ after: after === null ? null : idPart(after) })}`, options),
  article: (id: number, options?: CallOptions) => getJson<ArticleAnswer>(`/api/articles/${idPart(id)}`, options),
  define: (term: string, options?: CallOptions) => getJson<DefineResponse>(`/api/define${query({ term })}`, options),
}

/**
 * The signed-in person's account (src/server/routes/auth.ts and me.ts). Every answer is private and
 * never stored; the session is in cookies only the API sets and reads.
 */
export const accountApi = {
  /** Who is signed in, only to draw the screen. A 401 means nobody. */
  me: (options?: CallOptions) => getJson<MeResponse>('/api/me', options),
  signIn: (email: string, password: string, options?: CallOptions) =>
    sendJson<SignInResponse>('POST', '/api/auth/sign-in', { email, password }, options),
  /** The code from the person's authenticator app, after their password or link; or a newer one, for a role. */
  code: (code: string, options?: CallOptions) => sendJson<SignInResponse>('POST', '/api/auth/code', { code }, options),
  signOut: (options?: CallOptions) => sendJson<SignOutResponse>('POST', '/api/auth/sign-out', {}, options),
  /** Sends an email link's token, from after the # on /confirm, so the API can sign the person in. */
  confirm: (tokenHash: string, type: (typeof emailLinkTypes)[number], options?: CallOptions) =>
    sendJson<SignInResponse>('POST', '/api/auth/confirm', { tokenHash, type }, options),
  /** Asks for a reset link. The answer is the same whether or not the address has an account. */
  reset: (email: string, options?: CallOptions) => sendJson<ResetResponse>('POST', '/api/auth/reset', { email }, options),
  /** One change: a typed username, or a new password (with the current one, unless just from a link). */
  update: (change: UpdateMeInput, options?: CallOptions) => sendJson<UpdateMeResponse>('PATCH', '/api/me', change, options),
  /** A new random username. */
  drawHandle: (options?: CallOptions) => sendJson<NewHandleResponse>('POST', '/api/me/handle', {}, options),
  /** Begins two-factor sign-in: the key and QR code for an authenticator app, answered only here, once. */
  startTwoFactor: (currentPassword: string, options?: CallOptions) =>
    sendJson<TwoFactorSetup>('POST', '/api/me/two-factor', { currentPassword }, options),
  /** Turns it on, with the app's first code. */
  turnOnTwoFactor: (code: string, options?: CallOptions) => sendJson<TwoFactorResponse>('PUT', '/api/me/two-factor', { code }, options),
  /** Turns it off, with a code. Refused for a moderator or founder. */
  turnOffTwoFactor: (code: string, options?: CallOptions) =>
    sendJson<TwoFactorResponse>('DELETE', '/api/me/two-factor', { code }, options),
}

/**
 * Adding a picture (src/server/routes/uploads.ts): start a draft, send the file, have it checked, give
 * its caption and labels, and follow it until it's in the library. Every answer is private.
 */
export const uploadApi = {
  /** A draft, and the signed link to send the file to. The size is signed into the link. */
  start: (type: ImageType, size: number, options?: CallOptions) => sendJson<StartUploadAnswer>('POST', '/api/uploads', { type, size }, options),
  send: sendFile,
  /** Once the file has arrived: ok, a duplicate, blocked, or refused. */
  check: (id: string, options?: CallOptions) => sendJson<CheckUploadAnswer>('POST', `/api/uploads/${uploadPart(id)}/check`, {}, options),
  complete: (id: string, details: CompleteUploadInput, options?: CallOptions) =>
    sendJson<CompleteUploadAnswer>('POST', `/api/uploads/${uploadPart(id)}/complete`, details, options),
  /** Ends the caller's draft. The same answer whether or not there was one. */
  close: (id: string, options?: CallOptions) => sendJson<{ closed: true }>('DELETE', `/api/uploads/${uploadPart(id)}`, {}, options),
  status: (id: string, options?: CallOptions) => getJson<UploadStatusAnswer>(`/api/uploads/${uploadPart(id)}`, options),
}

/**
 * What a signed-in person does on an opened picture (src/server/routes/contributing.ts). Every answer
 * is private and never stored. The database decides what each person may do.
 */
export const contributeApi = {
  /** What the caller has done on a picture: their labels, readings, likes, save, flag and requests. */
  mine: (id: number, options?: CallOptions) => getJson<MyPictureAnswer>(`/api/me/images/${idPart(id)}`, options),
  addLabel: (id: number, text: string, options?: CallOptions) =>
    sendJson<AddLabelAnswer>('POST', `/api/images/${idPart(id)}/labels`, { text }, options),
  /** The caller's own label only. */
  deleteLabel: (id: number, label: number, options?: CallOptions) =>
    sendJson<DeletedAnswer>('DELETE', `/api/images/${idPart(id)}/labels/${idPart(label)}`, {}, options),
  /** Someone else's label: asks for it to come off, with a reason. */
  askRemoval: (id: number, label: number, reason: string, options?: CallOptions) =>
    sendJson<RemovalAnswer>('POST', `/api/images/${idPart(id)}/labels/${idPart(label)}/removal`, { reason }, options),
  writeReading: (id: number, text: string, options?: CallOptions) =>
    sendJson<ReadingAnswer>('POST', `/api/images/${idPart(id)}/readings`, { text }, options),
  deleteReading: (reading: number, options?: CallOptions) => sendJson<DeletedAnswer>('DELETE', `/api/readings/${idPart(reading)}`, {}, options),
  /** The Undo after deleting a reading, within the database's few seconds. */
  restoreReading: (reading: number, options?: CallOptions) =>
    sendJson<RestoredAnswer>('POST', `/api/readings/${idPart(reading)}/restore`, {}, options),
  like: (reading: number, liked: boolean, options?: CallOptions) =>
    sendJson<LikeAnswer>(liked ? 'PUT' : 'DELETE', `/api/readings/${idPart(reading)}/like`, {}, options),
  save: (id: number, saved: boolean, options?: CallOptions) =>
    sendJson<SaveAnswer>(saved ? 'PUT' : 'DELETE', `/api/images/${idPart(id)}/save`, {}, options),
  /** A picture, or a label, reading or change on it, for Sahor and Justin to look at. */
  flag: (picture: number, what: FlagTarget, reason: string, options?: CallOptions) =>
    sendJson<FlagAnswer>(
      'POST',
      '/api/flags',
      {
        picture: Number(idPart(picture)),
        ...(what.label === undefined ? {} : { label: Number(idPart(what.label)) }),
        ...(what.reading === undefined ? {} : { reading: Number(idPart(what.reading)) }),
        ...(what.edit === undefined ? {} : { edit: Number(idPart(what.edit)) }),
        reason,
      },
      options,
    ),
  /** A picture's details: only the fields that changed. */
  editDetails: (id: number, change: EditDetailsInput, options?: CallOptions) =>
    sendJson<EditDetailsAnswer>('PATCH', `/api/images/${idPart(id)}`, change, options),
  /** The caller's own picture, for good, with everything on it. */
  deletePicture: (id: number, options?: CallOptions) => sendJson<DeletedAnswer>('DELETE', `/api/images/${idPart(id)}`, {}, options),
}

/** A place in Activity, as the API answered it, as it goes into an address or a body. */
function placePart(place: string): string {
  if (readPlace(place) === null) throw new Error('That isn\'t a place in Activity.')
  return place
}

/**
 * My field and Activity (src/server/routes/my-field.ts and activity.ts, pull request 22): only ever the
 * signed-in person's own. Every answer is private and never stored.
 */
export const curatorApi = {
  /** Their saved pictures, newest saved first, with their own search (no terms: all of them). */
  myField: (terms: readonly string[], after: number | null, options?: CallOptions) =>
    getJson<MyFieldAnswer>(
      `/api/me/field${query({ q: terms.length > 0 ? searchQuery([...terms]) : null, after: after === null ? null : idPart(after) })}`,
      options,
    ),
  /** What changed, newest first: the newest 20 for the panel, or 50 a page for the history page. */
  activity: (before: string | null, limit: typeof activityPanelSize | typeof activityPageSize, options?: CallOptions) =>
    getJson<ActivityAnswer>(`/api/activity${query({ before: before === null ? null : placePart(before), limit })}`, options),
  /** Everything up to the newest row shown has been seen. */
  seen: (until: string, options?: CallOptions) => sendJson<ActivitySeenAnswer>('POST', '/api/activity/seen', { until: placePart(until) }, options),
}

/**
 * Reading Mode (src/server/routes/reading-mode.ts, pull request 22): the server draws the pictures, and
 * what's written there names the picture beside it, so the pair can be recorded. Every answer is private.
 */
export const readingModeApi = {
  /** Two pictures from the field's labels (none: the whole library), or one beside the kept one after a Skip. */
  draw: (labels: readonly number[], keep: number | null, options?: CallOptions) =>
    sendJson<DrawAnswer>(
      'POST',
      '/api/reading/draw',
      { labels: labels.map((label) => Number(idPart(label))), ...(keep === null ? {} : { keep: Number(idPart(keep)) }) },
      options,
    ),
  addLabel: (id: number, text: string, pairedWith: number, options?: CallOptions) =>
    sendJson<AddLabelAnswer>('POST', `/api/images/${idPart(id)}/labels`, { text, pairedWith: Number(idPart(pairedWith)) }, options),
  writeReading: (id: number, text: string, pairedWith: number, options?: CallOptions) =>
    sendJson<ReadingAnswer>('POST', `/api/images/${idPart(id)}/readings`, { text, pairedWith: Number(idPart(pairedWith)) }, options),
}

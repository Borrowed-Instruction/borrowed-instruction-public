// The processor's three routes, each a POST that needs one of the shared secrets:
// - /api/wake: answers at once, so the processor is warm when the upload arrives
// - /api/inspect: reads the upload, checks it and answers its facts and hashes; writes nothing
// - /api/make: reads it again and, if it's the same file, writes the original and the web sizes
// Answers are JSON and never cached. A refusal about the file answers 422 with { ok: false, refused };
// R2 failing answers 502; running out of time before writing, or sharp's readers not being locked,
// answers 503; anything unexpected answers 500, with the details only in the logs. The API treats
// every answer but 200 and 422 as a failure to retry or give up on, never as a refusal.
import { originalHeaders, webFileHeaders, type InspectAnswer, type MakeAnswer, type Refusal } from './contract.js'
import { checkFile, hashFile, makeFiles, readersLocked, sha256 } from './image.js'
import { extensionFits, readCapped, readUpload, writeFile, type Fetch } from './links.js'
import { BadRequest, inspectCall, makeCall, maxBodyBytes } from './request.js'
import { callerAllowed, type Settings } from './settings.js'

/** One line of the logs. Never a link (they carry signatures) or a file key. */
export type Log = (entry: Readonly<Record<string, unknown>>) => void

export type Deps = {
  readonly settings: Settings | null
  /** How R2 is reached: the real fetch, or a stand-in in the tests. */
  readonly fetch: Fetch
  readonly log: Log
  /** The time in milliseconds, for the deadline; performance.now unless a test sets it. */
  readonly now?: () => number
}

/**
 * make writes nothing once this long has passed since the call came in: it answers 503 instead, rather
 * than be cut off by Vercel's 60 seconds partway through writing.
 */
export const writeDeadlineMs = 45_000

type Note = Record<string, unknown>
type Context = { readonly settings: Settings; readonly deps: Deps; readonly note: Note; readonly started: number; readonly now: () => number }
type Handler = (request: Request, context: Context) => Promise<Response>

const routes: Readonly<Record<string, Handler>> = {
  '/api/wake': wake,
  '/api/inspect': inspect,
  '/api/make': make,
}

/** R2 couldn't be reached, or refused. */
class Unreachable extends Error {}

export function createApp(deps: Deps): (request: Request) => Promise<Response> {
  const now = deps.now ?? (() => performance.now())
  return async (request) => {
    const started = now()
    const route = new URL(request.url).pathname
    const handler = Object.hasOwn(routes, route) ? routes[route] : undefined
    if (handler === undefined) return answer(404, { error: 'Not found.' })
    if (request.method !== 'POST') return answer(405, { error: 'Only POST.' }, { Allow: 'POST' })
    if (deps.settings === null) return answer(503, { error: 'The processor isn\'t set up.' })
    if (!callerAllowed(request.headers.get('Authorization'), deps.settings)) {
      deps.log({ route, status: 401 })
      return answer(401, { error: 'Not allowed.' })
    }
    const note: Note = { route }
    if (!(await readersLocked)) {
      deps.log({ ...note, status: 503, error: 'sharp\'s readers aren\'t locked to BI\'s three formats' })
      return answer(503, { error: 'The processor isn\'t safe to run.' })
    }
    let response: Response
    try {
      response = await handler(request, { settings: deps.settings, deps, note, started, now })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof BadRequest) {
        response = answer(400, { error: message })
      } else if (error instanceof Unreachable) {
        note['error'] = message
        response = answer(502, { error: 'Cloudflare R2 couldn\'t be reached, or refused.' })
      } else {
        note['error'] = message
        response = answer(500, { error: 'Something went wrong.' })
      }
    }
    deps.log({ ...note, status: response.status, totalMs: Math.round(now() - started) })
    return response
  }
}

async function wake(request: Request): Promise<Response> {
  await request.body?.cancel()
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
}

async function inspect(request: Request, { settings, deps, note }: Context): Promise<Response> {
  const call = inspectCall(await body(request), settings.accountId)
  const ms: Record<string, number> = {}
  note['ms'] = ms
  const read = await timed(ms, 'read', () => reach(() => readUpload(deps.fetch, call.upload, call.limits.bytes)))
  if (!read.ok) return refuse(read.refused, note)
  const checked = await timed(ms, 'check', () => checkFile(read.bytes, call.limits))
  if (!checked.ok) return refuse(checked.refused, note)
  Object.assign(note, { type: checked.type, width: checked.width, height: checked.height, frames: checked.frames, bytes: checked.bytes })
  let hashes
  try {
    hashes = await timed(ms, 'hash', () => hashFile(read.bytes, checked))
  } catch (error) {
    note['detail'] = error instanceof Error ? error.message : String(error)
    return refuse('unreadable', note)
  }
  const result: InspectAnswer = {
    ok: true,
    type: checked.type,
    width: checked.width,
    height: checked.height,
    frames: checked.frames,
    bytes: checked.bytes,
    ...hashes,
    ms,
  }
  return answer(200, result)
}

async function make(request: Request, { settings, deps, note, started, now }: Context): Promise<Response> {
  const call = makeCall(await body(request), settings.accountId)
  const ms: Record<string, number> = {}
  note['ms'] = ms
  const read = await timed(ms, 'read', () => reach(() => readUpload(deps.fetch, call.upload, call.limits.bytes)))
  if (!read.ok) return refuse(read.refused, note)
  // The uploader's link can still write to the upload, so it may not be the file inspect read and the
  // duplicate check passed. If it isn't, nothing is made.
  if (sha256(read.bytes) !== call.sha256) return refuse('changed', note)
  const checked = await timed(ms, 'check', () => checkFile(read.bytes, call.limits))
  if (!checked.ok) return refuse(checked.refused, note)
  // The same file as inspect read, so the API signed the original's link for another type: its mistake.
  if (!extensionFits(call.original.extension, checked.type)) throw new BadRequest('The original\'s link is for another type.')
  Object.assign(note, { type: checked.type, width: checked.width, height: checked.height, frames: checked.frames, bytes: checked.bytes })
  let made
  try {
    made = await makeFiles(read.bytes, checked, call.web.map((link) => link.width))
  } catch (error) {
    note['detail'] = error instanceof Error ? error.message : String(error)
    return refuse('unreadable', note)
  }
  Object.assign(ms, made.ms)
  if (now() - started > writeDeadlineMs) {
    note['error'] = 'out of time before writing'
    return answer(503, { error: 'Making the files took too long.' })
  }
  // Every write is waited for, so none is still landing after the answer. If any failed, the answer is
  // 502 and some files may be there: the API treats them as not there, and the draft's erasing deletes them.
  const writes = await timed(ms, 'write', () =>
    Promise.allSettled([
      ...call.web.map((link, i) => writeFile(deps.fetch, link, made.web[i]?.data ?? new Uint8Array(0), webFileHeaders)),
      writeFile(deps.fetch, call.original, made.original.data, originalHeaders(checked.type)),
    ]),
  )
  const failed = writes.filter((write) => write.status === 'rejected')
  if (failed.length > 0) {
    const first = failed[0]?.reason
    throw new Unreachable(`${failed.length} of ${writes.length} writes failed: ${first instanceof Error ? first.message : String(first)}`)
  }
  const result: MakeAnswer = {
    ok: true,
    type: checked.type,
    width: made.original.width,
    height: made.original.height,
    frames: made.original.frames,
    bytes: made.original.data.length,
    web: made.web.map((size) => ({ width: size.width, madeWidth: size.madeWidth, bytes: size.data.length })),
    tone: made.tone,
    hue: made.hue,
    ms,
  }
  return answer(200, result)
}

/** The call's JSON body, at most maxBodyBytes. */
async function body(request: Request): Promise<unknown> {
  if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    await request.body?.cancel()
    throw new BadRequest('The body must be JSON.')
  }
  const bytes = await readCapped(request.body, maxBodyBytes)
  if (bytes === null) throw new BadRequest('The body is too large.')
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown
  } catch {
    throw new BadRequest('The body must be JSON.')
  }
}

/** Runs a call to R2, turning its failures into Unreachable. */
async function reach<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw new Unreachable(error instanceof Error ? error.message : String(error))
  }
}

async function timed<T>(ms: Record<string, number>, step: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now()
  try {
    return await work()
  } finally {
    ms[step] = Math.round(performance.now() - start)
  }
}

function refuse(refused: Refusal, note: Note): Response {
  note['refused'] = refused
  return answer(422, { ok: false, refused })
}

function answer(status: number, json: unknown, headers: Readonly<Record<string, string>> = {}): Response {
  return new Response(JSON.stringify(json), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  })
}

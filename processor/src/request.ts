// The shape of each call's body, checked by hand (the processor has no packages but sharp). Anything
// unexpected, an unknown field included, is refused: the API and the processor must agree exactly.
import { webWidths, type Limits } from './contract.js'
import { ceilings } from './image.js'
import { originalLink, uploadLink, webLink, type Link } from './links.js'

/** The most a call's body may be. Links are long, but there are at most six of them. */
export const maxBodyBytes = 32 * 1024

export class BadRequest extends Error {}

type Body = Readonly<Record<string, unknown>>

function object(value: unknown, what: string, keys: readonly string[]): Body {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new BadRequest(`${what} must be an object.`)
  const extra = Object.keys(value).filter((key) => !keys.includes(key))
  if (extra.length > 0) throw new BadRequest(`${what} has fields the processor doesn't take.`)
  return value as Body
}

function whole(value: unknown, what: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new BadRequest(`${what} must be a whole number from 1 to ${max}.`)
  }
  return value
}

function limits(value: unknown): Limits {
  const body = object(value, 'limits', ['bytes', 'pixels', 'frames'])
  return {
    bytes: whole(body['bytes'], 'limits.bytes', ceilings.bytes),
    pixels: whole(body['pixels'], 'limits.pixels', ceilings.pixels),
    frames: whole(body['frames'], 'limits.frames', ceilings.frames),
  }
}

export type InspectCall = { readonly upload: Link; readonly limits: Limits }

export function inspectCall(value: unknown, accountId: string): InspectCall {
  const body = object(value, 'The body', ['upload', 'limits'])
  const upload = uploadLink(body['upload'], accountId)
  if (upload === null) throw new BadRequest('upload must be a signed link to an upload.')
  return { upload, limits: limits(body['limits']) }
}

export type MakeCall = InspectCall & {
  readonly sha256: string
  readonly original: Link & { readonly extension: string }
  readonly web: readonly (Link & { readonly width: number })[]
}

export function makeCall(value: unknown, accountId: string): MakeCall {
  const body = object(value, 'The body', ['upload', 'limits', 'sha256', 'original', 'web'])
  const { upload, limits: checkedLimits } = inspectCall({ upload: body['upload'], limits: body['limits'] }, accountId)
  const sha256 = body['sha256']
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new BadRequest('sha256 must be 64 hex digits.')
  const original = originalLink(body['original'], accountId)
  if (original === null) throw new BadRequest('original must be a signed link to an original.')
  const list = body['web']
  if (!Array.isArray(list) || list.length < 1 || list.length > webWidths.length) {
    throw new BadRequest(`web must list 1 to ${webWidths.length} web sizes.`)
  }
  const web = list.map((item, i) => {
    const entry = object(item, `web[${i}]`, ['width', 'link'])
    const width = whole(entry['width'], `web[${i}].width`, 4_096)
    if (!(webWidths as readonly number[]).includes(width)) throw new BadRequest(`web[${i}].width must be one of ${webWidths.join(', ')}.`)
    const link = webLink(entry['link'], accountId)
    if (link === null || link.width !== width) throw new BadRequest(`web[${i}].link must be a signed link to that web size.`)
    return link
  })
  // One upload's files: one key throughout. The original stays private, beside the upload, and the
  // web sizes go to the other bucket, in one version, each width once.
  const links: readonly Link[] = [upload, original, ...web]
  if (links.some((link) => link.key !== upload.key)) throw new BadRequest('Every link must be for the same upload.')
  if (original.bucket !== upload.bucket) throw new BadRequest('The original must go beside the upload.')
  if (web.some((link) => link.bucket === upload.bucket || link.bucket !== web[0]?.bucket)) {
    throw new BadRequest('The web sizes must all go to the web bucket.')
  }
  if (new Set(web.map((link) => link.url.pathname.split('/')[2])).size !== 1) throw new BadRequest('The web sizes must be one version.')
  if (new Set(web.map((link) => link.width)).size !== web.length) throw new BadRequest('Each web size must be listed once.')
  return { upload, limits: checkedLimits, sha256, original, web }
}

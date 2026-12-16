// The API's client for the picture processor (processor/, its own Vercel project). One fixed address,
// the secret in a header, a time limit on every call, a cap on what's read, and no redirects. Every
// answer is checked against processor/src/contract.ts: a 200 is the processor's facts, a 422 is a
// refusal about the file, and anything else is a failure, never a refusal.
import { z } from 'zod'
import {
  imageTypes,
  refusals,
  type InspectRequest,
  type Limits,
  type MakeRequest,
  type Refusal,
} from '../../processor/src/contract.js'
import type { ProcessorSettings } from './settings.js'

/**
 * How long each call may take, in milliseconds. Inspect and make together stay inside the API's 90
 * seconds, and make is given less when less is left (checkBudget in routes/uploads.ts). make stops
 * writing at 45 seconds; one still writing at 58 is given up on, and the draft's erasing deletes
 * whatever it wrote.
 */
export const processorTimeouts = { wake: 5_000, inspect: 30_000, make: 58_000 } as const

/** The most of an answer that's read. */
const maxAnswerBytes = 64 * 1024

const hex = (length: number) => z.string().regex(new RegExp(`^[0-9a-f]{${length}}$`))
const whole = z.number().int()
const timings = z.record(z.string().regex(/^[a-z0-9]{1,20}$/), z.number().nonnegative()).refine((ms) => Object.keys(ms).length <= 20)
const facts = {
  type: z.enum(imageTypes),
  width: whole.positive(),
  height: whole.positive(),
  frames: whole.positive(),
  bytes: whole.positive(),
}

const inspected = z.object({
  ok: z.literal(true),
  ...facts,
  sha256: hex(64),
  phash: hex(16),
  pdq: hex(64),
  pdqQuality: whole.min(0).max(100),
  ms: timings,
})

const made = z.object({
  ok: z.literal(true),
  ...facts,
  web: z.array(z.object({ width: whole.positive(), madeWidth: whole.positive(), bytes: whole.positive() })).min(1).max(8),
  tone: z.string().regex(/^#[0-9a-f]{6}$/),
  hue: whole.min(0).max(359),
  ms: timings,
})

const refused = z.object({ ok: z.literal(false), refused: z.enum(refusals) })

export type Inspected = z.infer<typeof inspected>
export type Made = z.infer<typeof made>
export type Refused = { readonly ok: false; readonly refused: Refusal }

export type ProcessorClient = {
  /** Starts the processor, so it's warm when the upload arrives. Never throws. */
  wake(): Promise<void>
  inspect(request: InspectRequest): Promise<Inspected | Refused>
  /** `within`: the most milliseconds to wait, when less than the usual time limit is left. */
  make(request: MakeRequest, within?: number): Promise<Made | Refused>
}

/** The processor couldn't be reached, timed out, or answered something other than 200 or 422. */
export class ProcessorFailed extends Error {}

type Fetch = (request: Request) => Promise<Response>

export function createProcessorClient(settings: ProcessorSettings, send: Fetch = (request) => fetch(request)): ProcessorClient {
  const call = async (route: 'wake' | 'inspect' | 'make', body: unknown, within = Infinity): Promise<{ status: number; json: unknown }> => {
    let response: Response
    try {
      response = await send(
        new Request(`${settings.url}/api/${route}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${settings.secret}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(Math.max(0, Math.floor(Math.min(processorTimeouts[route], within)))),
        }),
      )
    } catch (error) {
      throw new ProcessorFailed(`The processor couldn't be reached: ${error instanceof Error ? error.name : 'error'}.`)
    }
    const text = await cappedText(response)
    if (response.status !== 200 && response.status !== 422) {
      throw new ProcessorFailed(`The processor answered ${response.status}.`)
    }
    try {
      return { status: response.status, json: text === '' ? null : (JSON.parse(text) as unknown) }
    } catch {
      throw new ProcessorFailed('The processor\'s answer wasn\'t JSON.')
    }
  }

  const answer = <T>(schema: z.ZodType<T>, result: { status: number; json: unknown }): T | Refused => {
    const parsed = result.status === 200 ? schema.safeParse(result.json) : refused.safeParse(result.json)
    if (!parsed.success) throw new ProcessorFailed('The processor\'s answer wasn\'t in the shape agreed.')
    return parsed.data
  }

  return {
    async wake() {
      try {
        await call('wake', {})
      } catch {
        // Waking is only to save time: if it fails, inspect starts the processor anyway.
      }
    },
    inspect: async (request) => answer(inspected, await call('inspect', request)),
    make: async (request, within) => answer(made, await call('make', request, within)),
  }
}

/**
 * What's wrong with what the processor made, measured against what it inspected and what it was asked
 * for, or null if nothing. The database trusts the type, the size and the colour it's given, so a
 * processor bug can't store a picture as something it isn't.
 */
export function madeDisagrees(files: Made, checked: Inspected, widths: readonly number[]): string | null {
  if (files.type !== checked.type) return 'The made file\'s type isn\'t the inspected one.'
  if (files.width !== checked.width || files.height !== checked.height) return 'The made file\'s size isn\'t the inspected one.'
  if (files.web.length !== widths.length || files.web.some((size, at) => size.width !== widths[at])) {
    return 'The web sizes made aren\'t the ones asked for.'
  }
  if (files.web.some((size) => size.madeWidth > size.width || size.madeWidth > files.width)) return 'A web size is wider than it may be.'
  return null
}

/** The limits a processor call is made with, from the database's settings. */
export type { Limits }

async function cappedText(response: Response): Promise<string> {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxAnswerBytes) {
      await reader.cancel()
      throw new ProcessorFailed('The processor\'s answer was larger than BI reads.')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

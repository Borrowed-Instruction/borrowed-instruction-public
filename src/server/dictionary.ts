// Looks a word up on Wiktionary, for the dictionary line under a search. The rules ("Rules for
// GET /api/define" in the architecture doc):
// - one fixed host; the term only ever fills one path segment, encoded
// - no redirects except one to the same kind of address on the same host
// - a short time limit, and a cap on how much is read
// - HTML is read with a real parser (parse5) and only its text is kept; no HTML is ever passed on
// - the answer is checked against the shared schema: strings only, a known part of speech, a cap
import { parseFragment } from 'parse5'
import { z } from 'zod'
import { definitionSchema, maxDefinitionLength, type Definition } from '../shared/definitions.js'

const wiktionary = 'https://en.wiktionary.org'
const definitionPath = '/api/rest_v1/page/definition/'

/** Wikimedia asks every client to say who it is. */
const userAgent = 'BorrowedInstruction/1.0 (https://github.com/Borrowed-Instruction/borrowed-instruction)'

const timeLimitMs = 3_000
const maxBodyBytes = 1_000_000
const maxTermLength = 60

export type Lookup = {
  readonly definition: Definition | null
  /**
   * False when the answer is only true for now (Wiktionary was slow, failed or said something
   * unexpected): it mustn't be cached.
   */
  readonly lasting: boolean
}

const none: Lookup = { definition: null, lasting: true }
const failed: Lookup = { definition: null, lasting: false }

// What BI reads from Wiktionary's answer; everything else in it is ignored.
const wiktionaryAnswer = z.object({
  en: z
    .array(
      z.object({
        partOfSpeech: z.string(),
        definitions: z.array(z.object({ definition: z.string() })),
      }),
    )
    .optional(),
})

/**
 * The Wiktionary page name for a term, or null for one that gets no line: empty or too long, a
 * sentence (punctuation, or more than three words, as in the browser), characters a page name
 * can't hold, control characters, or broken text.
 */
export function wiktionaryTitle(term: string): string | null {
  const text = term.trim().replace(/\s+/g, ' ')
  if (text === '' || text.length > maxTermLength) return null
  if (/[.?!,;:]/.test(text) || text.split(' ').length > 3) return null
  if (/[\p{Cc}\p{Cf}#<>[\]{}|/\\%]/u.test(text)) return null
  try {
    // Throws on broken text (an unpaired surrogate).
    return encodeURIComponent(text.replace(/ /g, '_'))
  } catch {
    return null
  }
}

export async function lookUpDefinition(term: string, fetchFrom: typeof fetch = fetch): Promise<Lookup> {
  const title = wiktionaryTitle(term)
  if (title === null) return none
  try {
    const answer = await ask(`${wiktionary}${definitionPath}${title}`, fetchFrom, 1)
    if (answer === 'not found') return none
    if (answer === 'failed') return failed
    const parsed = wiktionaryAnswer.safeParse(answer)
    if (!parsed.success) return failed
    return { definition: firstEnglishSense(parsed.data), lasting: true }
  } catch (error) {
    // Slow, unreachable or unreadable: say so in the logs, without the term.
    console.warn('[define] Wiktionary lookup failed:', error instanceof Error ? error.name : 'unknown error')
    return failed
  }
}

async function ask(url: string, fetchFrom: typeof fetch, redirectsLeft: number): Promise<unknown> {
  const response = await fetchFrom(url, {
    headers: { 'User-Agent': userAgent, Accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(timeLimitMs),
  })
  if (response.status >= 300 && response.status < 400) {
    const next = sameKindOfAddress(response.headers.get('location'), url)
    if (next === null || redirectsLeft === 0) return 'not found'
    return ask(next, fetchFrom, redirectsLeft - 1)
  }
  if (response.status === 404) return 'not found'
  if (response.status !== 200 || !(response.headers.get('content-type') ?? '').includes('application/json')) {
    return 'failed'
  }
  const body = await readCapped(response)
  return body === null ? 'failed' : (JSON.parse(body) as unknown)
}

// A redirect is followed only to another definition on Wiktionary, with nothing after a ?.
function sameKindOfAddress(location: string | null, from: string): string | null {
  if (location === null) return null
  try {
    const next = new URL(location, from)
    const ok = next.origin === wiktionary && next.pathname.startsWith(definitionPath) && next.search === ''
    return ok ? `${next.origin}${next.pathname}` : null
  } catch {
    return null
  }
}

async function readCapped(response: Response): Promise<string | null> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBodyBytes) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

function firstEnglishSense(answer: z.output<typeof wiktionaryAnswer>): Definition | null {
  const entry = answer.en?.[0]
  if (entry === undefined) return null
  for (const sense of entry.definitions) {
    const text = shortened(plainText(sense.definition))
    if (text === '') continue
    const checked = definitionSchema.safeParse({ partOfSpeech: entry.partOfSpeech.trim().toLowerCase(), text })
    return checked.success ? checked.data : null
  }
  return null
}

// Elements whose text isn't part of the sense itself: sub-senses, examples, quotations and notes.
const skipped = new Set(['script', 'style', 'template', 'sup', 'ol', 'ul', 'dl', 'table'])

type HtmlNode = { nodeName: string; value?: string; childNodes?: HtmlNode[] }

/** The text of a piece of HTML, read by a real parser: tags, links and entities become plain text. */
export function plainText(html: string): string {
  const parts: string[] = []
  const walk = (node: HtmlNode) => {
    for (const child of node.childNodes ?? []) {
      if (child.nodeName === '#text') parts.push(child.value ?? '')
      else if (!skipped.has(child.nodeName)) walk(child)
    }
  }
  walk(parseFragment(html) as unknown as HtmlNode)
  return parts.join('').replace(/\s+/g, ' ').trim().replace(/\.$/, '')
}

function shortened(text: string): string {
  if (text.length <= maxDefinitionLength) return text
  const cut = text.slice(0, maxDefinitionLength - 1)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:]+$/, '')}…`
}

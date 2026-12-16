// A label's dictionary line, shared by the browser and the API.
// GET /api/define?term=… answers with a DefineResponse. The API asks Wiktionary, keeps the first
// English sense as plain text, and answers `definition: null` for a sentence, an unknown word, or
// when Wiktionary is slow or unreachable. Wiktionary is credited once, in the homepage's footer.
import { z } from 'zod'

/** The parts of speech BI shows, as Wiktionary names them, lowercase. Anything else: no line. */
export const partsOfSpeech = [
  'noun',
  'proper noun',
  'verb',
  'adjective',
  'adverb',
  'pronoun',
  'preposition',
  'conjunction',
  'interjection',
  'determiner',
  'article',
  'numeral',
  'particle',
  'phrase',
  'prepositional phrase',
  'idiom',
  'proverb',
  'prefix',
  'suffix',
  'abbreviation',
  'initialism',
  'acronym',
  'contraction',
  'symbol',
  'letter',
] as const

/** The longest line the API sends, in characters. Longer senses are cut at a word, with "…". */
export const maxDefinitionLength = 300

export const definitionSchema = z.object({
  partOfSpeech: z.enum(partsOfSpeech),
  /** Plain text, without a closing full stop. */
  text: z.string().min(1).max(maxDefinitionLength),
})

export type Definition = z.infer<typeof definitionSchema>

export type DefineResponse = { term: string; definition: Definition | null }

/** What GET /api/define accepts. Longer terms are refused; sentences answer `definition: null`. */
export const defineInput = z.object({ term: z.string().min(1).max(200) })

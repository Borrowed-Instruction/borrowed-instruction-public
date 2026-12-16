import { defineInput, type DefineResponse } from '../../shared/definitions.js'
import { lookUpDefinition } from '../dictionary.js'
import { defineRoute } from './define-route.js'

/**
 * The tag for one word: `define:` and the word, lowercase and fully percent-encoded, so it holds
 * only the characters a tag may (encodeURIComponent leaves ' ( ) * ~ ! as they are). None for a
 * word too long for a tag, or broken text; the `define` tag still covers it.
 */
export function termTag(term: string): string[] {
  try {
    const encoded = encodeURIComponent(term.trim().toLowerCase()).replace(
      /[!'()*~]/g,
      (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
    )
    const tag = `define:${encoded}`
    return tag.length <= 200 ? [tag] : []
  } catch {
    return []
  }
}

/**
 * A word's first English sense on Wiktionary, for the dictionary line under a search. Vercel's CDN
 * keeps each answer for a day, so most searches never reach Wiktionary. Tags: `define` for every
 * answer, and `define:<term>` for one word, so a bad definition can be deleted on its own.
 */
export const define = defineRoute({
  method: 'GET',
  path: '/api/define',
  caller: 'visitor',
  input: defineInput,
  cache: {
    seconds: 24 * 60 * 60,
    tags: ({ input }) => ['define', ...termTag(input.term)],
  },
  handler: async ({ input, dontCache }): Promise<DefineResponse> => {
    const { definition, lasting } = await lookUpDefinition(input.term)
    if (!lasting) dontCache()
    return { term: input.term, definition }
  },
})

// The Wiktionary lookup, with a stand-in for the network: what's asked, what's kept, and what
// happens when Wiktionary is slow, odd or unreachable.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lookUpDefinition, plainText, wiktionaryTitle } from '../../src/server/dictionary.js'

type Answer = { status?: number; body?: string; headers?: Record<string, string> }

// Answers each request in turn, and records where it went and how.
function wiktionaryAnswering(...answers: Answer[]) {
  const asked: { url: string; init: RequestInit | undefined }[] = []
  const fetchFrom = (async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), init })
    const answer = answers.shift() ?? { status: 500 }
    return new Response(answer.body ?? '', {
      status: answer.status ?? 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...answer.headers },
    })
  }) as typeof fetch
  return { fetchFrom, asked }
}

const senses = (partOfSpeech: string, ...definitions: string[]) =>
  JSON.stringify({ en: [{ partOfSpeech, language: 'English', definitions: definitions.map((definition) => ({ definition })) }] })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('looking a word up', () => {
  it('asks Wiktionary\'s one address, with the term as one encoded path segment', async () => {
    const { fetchFrom, asked } = wiktionaryAnswering({ body: senses('Noun', 'A thing.') })
    await lookUpDefinition('ice cream', fetchFrom)
    expect(asked.map((request) => request.url)).toEqual(['https://en.wiktionary.org/api/rest_v1/page/definition/ice_cream'])
    expect(asked[0]?.init?.redirect).toBe('manual')
    expect(new Headers(asked[0]?.init?.headers).get('user-agent')).toMatch(/^BorrowedInstruction\//)
  })

  it('keeps the first English sense with text, as plain text without its full stop', async () => {
    const { fetchFrom } = wiktionaryAnswering({
      body: senses('Noun', '', 'A smooth <a href="/wiki/surface">surface</a> &amp; <span class="x"></span>more.'),
    })
    expect(await lookUpDefinition('mirror', fetchFrom)).toEqual({
      definition: { partOfSpeech: 'noun', text: 'A smooth surface & more' },
      lasting: true,
    })
  })

  it('answers no line, to keep, for a word Wiktionary doesn\'t have', async () => {
    const { fetchFrom } = wiktionaryAnswering({ status: 404, body: '{}' })
    expect(await lookUpDefinition('xqzvplk', fetchFrom)).toEqual({ definition: null, lasting: true })
  })

  it('answers no line, to keep, for a part of speech BI doesn\'t show', async () => {
    const { fetchFrom } = wiktionaryAnswering({ body: senses('Romanization', 'Something.') })
    expect(await lookUpDefinition('word', fetchFrom)).toEqual({ definition: null, lasting: true })
  })

  it('cuts a long sense at a word, with an ellipsis', async () => {
    const { fetchFrom } = wiktionaryAnswering({ body: senses('Noun', `${'word '.repeat(100)}end.`) })
    const { definition } = await lookUpDefinition('long', fetchFrom)
    expect(definition?.text.length).toBeLessThanOrEqual(300)
    expect(definition?.text.endsWith('word…')).toBe(true)
  })

  // JSON can carry half-characters as escapes. Two low ones in a tag's name made parse5 throw before
  // 8.1.1 (GHSA-wp8c-jm64-5g84).
  it('reads a sense whose tag has broken text in its name', async () => {
    const { fetchFrom } = wiktionaryAnswering({ body: senses('Noun', 'A <b\uDC00\uDC00>smooth</b> surface.') })
    expect(await lookUpDefinition('word', fetchFrom)).toEqual({
      definition: { partOfSpeech: 'noun', text: 'A smooth surface' },
      lasting: true,
    })
  })
})

describe('when Wiktionary misbehaves, the answer is no line, and it isn\'t kept', () => {
  const quiet = () => vi.spyOn(console, 'warn').mockImplementation(() => {})

  it.each([
    ['an error', { status: 503 }],
    ['an answer that isn\'t JSON', { body: '<html>', headers: { 'Content-Type': 'text/html' } }],
    ['broken JSON', { body: '{"en": [' }],
    ['an unexpected shape', { body: JSON.stringify({ en: 'surprise' }) }],
    ['an answer over 1 MB', { body: `{"en":[],"padding":"${'x'.repeat(1_100_000)}"}` }],
  ])('%s', async (_case, answer) => {
    quiet()
    const { fetchFrom } = wiktionaryAnswering(answer)
    expect(await lookUpDefinition('word', fetchFrom)).toEqual({ definition: null, lasting: false })
  })

  it('no answer at all', async () => {
    const logged = quiet()
    const unreachable = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    expect(await lookUpDefinition('word', unreachable)).toEqual({ definition: null, lasting: false })
    expect(String(logged.mock.calls[0])).not.toContain('word')
  })
})

describe('redirects', () => {
  it('follows one to another definition on Wiktionary', async () => {
    const { fetchFrom, asked } = wiktionaryAnswering(
      { status: 301, headers: { Location: '/api/rest_v1/page/definition/colour' } },
      { body: senses('Noun', 'A hue.') },
    )
    expect((await lookUpDefinition('color', fetchFrom)).definition?.text).toBe('A hue')
    expect(asked[1]?.url).toBe('https://en.wiktionary.org/api/rest_v1/page/definition/colour')
  })

  it.each([
    ['another site', 'https://evil.example/api/rest_v1/page/definition/x'],
    ['another part of Wiktionary', 'https://en.wiktionary.org/w/api.php?action=query'],
    ['an address with settings after a ?', '/api/rest_v1/page/definition/x?redirect=https://evil.example'],
  ])('never follows one to %s', async (_case, location) => {
    const { fetchFrom, asked } = wiktionaryAnswering({ status: 302, headers: { Location: location } })
    expect(await lookUpDefinition('word', fetchFrom)).toEqual({ definition: null, lasting: true })
    expect(asked).toHaveLength(1)
  })

  it('never follows two in a row', async () => {
    const hop = { status: 301, headers: { Location: '/api/rest_v1/page/definition/next' } }
    const { fetchFrom, asked } = wiktionaryAnswering(hop, hop, { body: senses('Noun', 'Too far.') })
    expect((await lookUpDefinition('word', fetchFrom)).definition).toBeNull()
    expect(asked).toHaveLength(2)
  })
})

describe('terms that get no line, without asking Wiktionary', () => {
  it.each([
    ['empty', '   '],
    ['too long', 'a'.repeat(61)],
    ['a sentence', 'a word, then more'],
    ['more than three words', 'one two three four'],
    ['a slash', 'and/or'],
    ['a control character', 'red\u0000'],
    ['an invisible format character', 're​d'],
    ['broken text', 'red\uD800'],
    ['a percent sign', '100%'],
  ])('%s', async (_case, term) => {
    const { fetchFrom, asked } = wiktionaryAnswering()
    expect(wiktionaryTitle(term)).toBeNull()
    expect(await lookUpDefinition(term, fetchFrom)).toEqual({ definition: null, lasting: true })
    expect(asked).toHaveLength(0)
  })

  it('keeps accented letters and other scripts', () => {
    expect(wiktionaryTitle('café')).toBe('caf%C3%A9')
    expect(wiktionaryTitle('  ice   cream ')).toBe('ice_cream')
  })
})

describe('plain text', () => {
  it('keeps only the words: no tags, scripts, notes, examples or sub-senses', () => {
    const html =
      'To <a href="/wiki/reflect">reflect</a><sup>[1]</sup><script>alert(1)</script><style>p{}</style>.' +
      '<dl><dd>an example</dd></dl><ol><li>a sub-sense</li></ol>'
    expect(plainText(html)).toBe('To reflect')
  })

  it('decodes entities once, so text that looks like HTML stays text', () => {
    expect(plainText('a &lt;b&gt; tag &amp;amp; more')).toBe('a <b> tag &amp; more')
  })
})

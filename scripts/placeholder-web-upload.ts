// Step two of npm run placeholder:files: run once, from a terminal tab, for staging only
// (supabase/README.md, step 12). Sends the web sizes step one made (processor/scripts/
// placeholder-web-sizes.ts, in node_modules/.tmp/placeholder-web/) to bi-staging-web, at the same
// paths and with the headers an upload's web sizes get, so staging's ten placeholder pictures have
// files. The local Supabase's seed has the same keys, so the screens on this machine show them too.
//
// - It writes only to bi-staging-web, which is fixed here: there's no setting or argument for it.
// - It sends only the forty files it expects: w1/{key}/{width}.webp for the seed's ten keys and the
//   four web widths. Anything else in the folder stops it before anything is sent.
// - It writes only where nothing is there yet (If-None-Match), so running it twice changes nothing.
// - Its token's keys come from the environment, typed at a hidden prompt, never from a file. The
//   token is made for this alone (Object Read & Write, bi-staging-web only) and deleted afterwards.
// - It never prints a link or a file key.
//
// With --dry-run, it checks the files and lists them, and sends nothing.
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { AwsClient } from 'aws4fetch'

/** The only bucket this writes to. */
const bucket = 'bi-staging-web'
const webVersion = 1
/** The seed's ten pictures, by the names their keys are made from. */
const names = ['m01', 'm02', 'm03', 'm04', 'm05', 'm06', 'm07', 'm08', 'm09', 'm10'] as const

const dryRun = process.argv.includes('--dry-run')
const made = new URL('../node_modules/.tmp/placeholder-web/', import.meta.url)

// The processor's contract is named with .js, as Vercel runs it; Node runs it as the .ts file.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && specifier.endsWith('.js')) return nextResolve(`${specifier.slice(0, -3)}.ts`, context)
      throw error
    }
  },
})
const { webFileHeaders, webWidths } = await import('../processor/src/contract.js')

function setting(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`Set ${name} first (supabase/README.md, step 12).`)
  return value
}

// Every file step one should have made, and nothing else.
const expected = names.flatMap((name) => {
  const key = createHash('md5').update(`bi placeholder ${name}`).digest('hex')
  return webWidths.map((width) => ({ name, width, path: `w${webVersion}/${key}/${width}.webp` }))
})
let found: string[]
try {
  found = (await readdir(made, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => `${entry.parentPath}/${entry.name}`.slice(decodeURIComponent(made.pathname).length))
} catch {
  throw new Error('Make the files first: node processor/scripts/placeholder-web-sizes.ts')
}
const wanted = new Set(expected.map((file) => file.path))
if (found.length !== wanted.size || found.some((path) => !wanted.has(path))) {
  throw new Error('The folder doesn\'t hold exactly the forty web sizes. Make them again: node processor/scripts/placeholder-web-sizes.ts')
}

type Put = (path: string, data: Uint8Array) => Promise<'written' | 'already there'>

function r2Put(): Put {
  const accountId = setting('R2_ACCOUNT_ID')
  if (!/^[0-9a-f]{32}$/.test(accountId)) throw new Error('R2_ACCOUNT_ID isn\'t an account id.')
  const signer = new AwsClient({
    accessKeyId: setting('R2_ACCESS_KEY_ID'),
    secretAccessKey: setting('R2_SECRET_ACCESS_KEY'),
    service: 's3',
    region: 'auto',
    retries: 0,
  })
  return async (path, data) => {
    const url = `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${path}`
    const signed = await signer.sign(url, { method: 'PUT', headers: { ...webFileHeaders, 'If-None-Match': '*' }, body: data })
    const response = await fetch(new Request(signed, { redirect: 'manual', signal: AbortSignal.timeout(30_000) }))
    await response.body?.cancel()
    if (response.status === 412) return 'already there'
    if (response.status === 200) return 'written'
    throw new Error(`R2 refused a file: ${response.status}. Nothing after it was sent.`)
  }
}

const put = dryRun ? null : r2Put()
for (const file of expected) {
  const data = new Uint8Array(await readFile(new URL(file.path, made)))
  const done = put === null ? 'checked' : await put(file.path, data)
  console.log(`${file.name} ${file.width}: ${done} (${data.length} bytes)`)
}
console.log(dryRun ? 'Dry run: nothing was sent.' : `Done: staging's placeholder pictures have their files in ${bucket}.`)

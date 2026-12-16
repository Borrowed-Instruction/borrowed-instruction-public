// Step one of npm run placeholder:files (supabase/README.md, step 12). Makes the web sizes of the
// ten placeholder pictures (scripts/placeholder-pictures, supabase/seeds/1_library.sql) with the
// processor's own code, as an upload's are made, into node_modules/.tmp/placeholder-web/ at the
// paths they have in the web bucket: w1/{key}/{width}.webp, the key made from the file's name as
// the seed makes it. It reads and writes files on this machine only: no network, no settings.
// Step two, scripts/placeholder-web-upload.ts, sends them to staging.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'

/** The seed's ten pictures, by file name. */
const placeholders = ['m01.webp', 'm02.jpg', 'm03.jpg', 'm04.jpg', 'm05.jpg', 'm06.jpg', 'm07.jpg', 'm08.png', 'm09.jpg', 'm10.png'] as const
/** The placeholder pictures' web sizes are version 1 (the seed's web_version). */
const webVersion = 1

const pictures = new URL('../../scripts/placeholder-pictures/', import.meta.url)
const out = new URL('../../node_modules/.tmp/placeholder-web/', import.meta.url)

// The processor's files name each other with .js, as Vercel runs them; Node runs these .ts files as
// they are, so a .js that isn't there is looked for as .ts.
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
const { ceilings, checkFile, makeFiles } = await import('../src/image.js')
const { webWidths } = await import('../src/contract.js')

await rm(out, { recursive: true, force: true })
for (const file of placeholders) {
  const name = file.slice(0, file.indexOf('.'))
  const key = createHash('md5').update(`bi placeholder ${name}`).digest('hex')
  const bytes = new Uint8Array(await readFile(new URL(file, pictures)))
  const checked = await checkFile(bytes, { bytes: ceilings.bytes, pixels: ceilings.pixels, frames: 1 })
  if (!checked.ok) throw new Error(`${name} was refused: ${checked.refused}.`)
  const made = await makeFiles(bytes, checked, webWidths)
  const folder = new URL(`w${webVersion}/${key}/`, out)
  await mkdir(folder, { recursive: true })
  for (const web of made.web) {
    await writeFile(new URL(`${web.width}.webp`, folder), web.data)
    console.log(`${name} ${web.width}: made (${web.madeWidth} wide, ${web.data.length} bytes)`)
  }
}
console.log('Made the placeholder pictures\' web sizes.')

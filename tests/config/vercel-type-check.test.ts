// Vercel's own type check of the API. Its Node builder compiles api/index.ts, and every file it
// imports, with the repo's root tsconfig.json: it doesn't follow that file's references to
// tsconfig.server.json. Where the root file is silent it fills in its own options: with no "module",
// strict off and target ES2021, whose library has no Object.hasOwn. Errors only that check saw reached
// Vercel's build logs twice (#18, and after #25), without failing a build. This compiles the API the way
// the builder does, from the root file, and expects no errors.
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const configPath = fileURLToPath(new URL('../../tsconfig.json', import.meta.url))
const entry = fileURLToPath(new URL('../../api/index.ts', import.meta.url))

/**
 * The root file's compiler options, with the builder's defaults where it's silent. Those defaults
 * come from @vercel/node's source (packages/node/src/typescript.ts) and match the 7 errors in a
 * preview's build log in 2026-11. If Vercel's log shows type errors again and this passes, check
 * them against the builder's source.
 */
function builderOptions(): ts.CompilerOptions {
  const read = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path))
  if (read.error !== undefined) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'))
  const given = { ...((read.config as { compilerOptions?: Record<string, unknown> }).compilerOptions ?? {}) }
  if (given.module === undefined) Object.assign(given, { module: 'nodenext', moduleResolution: 'nodenext', strict: false })
  given.target ??= 'es2021'
  given.esModuleInterop ??= true
  // The builder emits JavaScript; checking needs none of that.
  Object.assign(given, { noEmit: true, declaration: false, sourceMap: false })
  const parsed = ts.parseJsonConfigFileContent({ compilerOptions: given, files: [], include: [] }, ts.sys, dirname(configPath))
  return parsed.options
}

describe('Vercel\'s own type check of the API', () => {
  it('reads the root tsconfig.json as strict, with the same library as the server', () => {
    const options = builderOptions()
    expect(options.strict).toBe(true)
    expect(options.lib).toContain('lib.es2023.d.ts')
  })

  it('keeps the root file\'s options the same as tsconfig.server.json\'s', () => {
    const optionsOf = (file: string) => {
      const read = ts.readConfigFile(fileURLToPath(new URL(`../../${file}`, import.meta.url)), (path) => ts.sys.readFile(path))
      const { tsBuildInfoFile: _where, ...options } = (read.config as { compilerOptions: Record<string, unknown> }).compilerOptions
      return options
    }
    expect(optionsOf('tsconfig.json')).toEqual(optionsOf('tsconfig.server.json'))
  })

  it('finds no errors in api/index.ts or anything it imports', { timeout: 60_000 }, () => {
    const program = ts.createProgram([entry], builderOptions())
    // The builder reports the files it compiles: the repo's own, not the packages' type files.
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.file === undefined || !diagnostic.file.fileName.includes('/node_modules/'))
      .filter((diagnostic) => ![6059, 18002, 18003].includes(diagnostic.code))
      .map((diagnostic) => {
        const where = diagnostic.file?.fileName.split('/code/').pop() ?? ''
        const line = diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : 0
        return `${where}:${line} TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`
      })
    expect(errors).toEqual([])
  })
})

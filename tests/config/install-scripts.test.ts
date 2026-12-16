// Packages never run their own code while they install (docs: CLAUDE.md, Workflow). A hijacked
// package's install script runs with whatever the machine holds: on Vercel, the deployment's
// settings. These tests keep every install in the repo with scripts off.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (file: string) => readFileSync(join(root, file), 'utf8')

// npm's settings files: key=value lines, # or ; for comments, and the last value wins.
function npmSettings(file: string): Map<string, string> {
  const settings = new Map<string, string>()
  for (const line of read(file).split('\n')) {
    const text = line.trim()
    if (text === '' || text.startsWith('#') || text.startsWith(';')) continue
    const [key = '', ...value] = text.split('=')
    settings.set(key.trim(), value.join('=').trim())
  }
  return settings
}

describe('install scripts', () => {
  // npm reads only the settings file in the folder it installs into (with --prefix, that folder),
  // so the app and the processor each need their own.
  it.each(['.npmrc', 'processor/.npmrc'])('are off in %s', (file) => {
    expect(npmSettings(file).get('ignore-scripts')).toBe('true')
  })

  // Vercel builds with the deployment's settings, secrets included.
  it.each(['vercel.json', 'processor/vercel.json'])('are off in Vercel\'s install for %s', (file) => {
    const config = JSON.parse(read(file)) as { installCommand?: string }
    expect(config.installCommand).toBe('npm ci --ignore-scripts')
  })

  it('are off in every install in the GitHub workflows', () => {
    const folder = '.github/workflows'
    const installs = readdirSync(join(root, folder))
      .filter((name) => /\.ya?ml$/.test(name))
      .flatMap((name) => read(`${folder}/${name}`).match(/\bnpm\s+(ci|install|i|add)\b.*/g) ?? [])
    expect(installs.length).toBeGreaterThan(0)
    expect(installs.filter((line) => !line.includes('--ignore-scripts'))).toEqual([])
  })
})

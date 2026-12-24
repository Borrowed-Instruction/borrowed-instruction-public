// One Escape closes one thing only while every screen, menu and drawer goes through useEscape: a
// listener of its own on the page closes whatever is behind a drawer as well as the drawer.
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (file: string) => readFileSync(join(root, file), 'utf8')

const webFiles = readdirSync(join(root, 'src/web'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
  .map((entry) => relative(root, join(entry.parentPath, entry.name)))

const escapes = 'src/web/design-system/escape/useEscape.ts'
const arrows = 'src/web/screens/focus/useArrows.ts'

describe('keys heard on the page', () => {
  it('are listened for only by the shared Escape rule and the arrows', () => {
    // An input's own onKeyDown is fine: this is for listeners on window, document or an element.
    const listening = /addEventListener\(\s*['"`]key(down|up|press)['"`]|\.onkey(down|up|press)\s*=/
    expect(webFiles.filter((file) => listening.test(read(file))).sort()).toEqual([escapes, arrows])
  })

  it('leave Escape to the shared rule', () => {
    expect(read(arrows)).not.toContain('Escape')
  })
})

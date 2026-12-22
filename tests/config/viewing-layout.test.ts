// The source files of pull request 25 (2026-12-21): Rearrange without Colour, the opened picture's grid
// and the fonts' fallbacks. CSS isn't run by the unit tests, so these read the files.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')

describe('Rearrange', () => {
  it('has Random, Name and Time, and no Colour', () => {
    const control = read('src/web/design-system/RearrangeControl/RearrangeControl.tsx')
    expect(control).toContain("label: 'Random'")
    expect(control).toContain("label: 'Name'")
    expect(control).toContain("label: 'Time'")
    expect(control).not.toMatch(/colour/i)
    expect(read('src/web/design-system/Board/layout.ts')).not.toMatch(/colourKey|'colour'/)
  })
})

describe('signing out', () => {
  it('forgets the order ← and → follow, which in My field is the person\'s saved pictures', () => {
    const app = read('src/web/App.tsx')
    const signOut = app.slice(app.indexOf('const signOut = async'), app.indexOf('reloadAccount()'))
    expect(signOut).toContain('setBrowse([])')
  })
})

describe('the opened picture\'s grid', () => {
  const css = read('src/web/screens/focus/ImageFocus.module.css')

  const tokens = read('src/web/design-system/tokens.css')

  it('is 12 columns with 16px margins and gutters: 2 for labels, 7 for the picture, 3 for readings', () => {
    expect(tokens).toContain('--bi-focus-gutter:16px;')
    expect(css).toContain('--col: calc((100cqw - 13 * var(--bi-focus-gutter)) / 12)')
    expect(css).toContain('--box-w: calc(7 * var(--col) + 6 * var(--bi-focus-gutter))')
    expect(css).toContain('grid-template-columns: calc(2 * var(--col) + var(--bi-focus-gutter)) var(--box-w) calc(3 * var(--col) + 2 * var(--bi-focus-gutter))')
  })

  it('keeps the container at 816 : 630, never taller than the window less 270px', () => {
    expect(tokens).toContain('--bi-focus-box-w:816;')
    expect(tokens).toContain('--bi-focus-box-h:630;')
    expect(tokens).toContain('--bi-focus-reserve:270px;')
    expect(css).toContain('min(var(--box-w) * var(--bi-focus-box-h) / var(--bi-focus-box-w), 100cqh - var(--bi-focus-reserve))')
  })

  it('sizes the picture by its shape, so a wide one is whole and no file\'s own size matters', () => {
    expect(css).toContain('width: min(100%, calc(var(--box-h) / var(--ratio)))')
    expect(css).not.toMatch(/70vh|52vw/)
  })

  it('takes its sizes from the tokens, not from numbers of its own', () => {
    const stage = css.slice(css.indexOf('.stage {'), css.indexOf('.rail {'))
    expect(stage).not.toMatch(/\d+px/)
  })

  it('wraps labels as chips and no longer measures the picture', () => {
    expect(css).toMatch(/\.labelList \{[^}]*flex-wrap: wrap/)
    expect(read('src/web/screens/focus/ImageFocus.tsx')).not.toMatch(/ResizeObserver|--rail-h/)
  })
})

describe('the fonts', () => {
  const tokens = read('src/web/design-system/tokens.css')

  it('have fallbacks (Sahor, 2026-12-21)', () => {
    expect(tokens).toContain("--bi-font-sans:'Helvetica Neue',Helvetica,Arial,sans-serif;")
    expect(tokens).toContain("--bi-font-serif:'Times New Roman',Times,serif;")
  })

  it('give the favicon the serif fallbacks too', () => {
    expect(read('public/favicon.svg')).toContain("font-family=\"'Times New Roman', Times, serif\"")
  })
})

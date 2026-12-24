// Which thing one Escape closes (src/web/design-system/escape/escape-stack.ts), with a stand-in for the
// page's key presses.
import { describe, expect, it } from 'vitest'
import { EscapeStack, type EscapeLayer, type EscapePress } from '../../src/web/design-system/escape/escape-stack'

function page() {
  let heard: ((press: EscapePress) => void) | null = null
  const stack = new EscapeStack((listener) => {
    heard = listener
    return () => (heard = null)
  })
  const closed: string[] = []
  const closeAll: (() => void)[] = []
  /** Opens something that takes itself out as it closes, as a screen does. */
  const open = (name: string, layer: EscapeLayer) => {
    const remove = stack.add(layer, () => {
      closed.push(name)
      remove()
    })
    closeAll.push(remove)
    return remove
  }
  const press = (key = 'Escape', used = false) => {
    let prevented = used
    heard?.({
      key,
      get defaultPrevented() {
        return prevented
      },
      preventDefault: () => (prevented = true),
    })
    return prevented
  }
  return { open, press, closed, listening: () => heard !== null }
}

describe('one Escape', () => {
  it('closes only the drawer, and the next what\'s behind it', () => {
    const { open, press, closed } = page()
    open('picture', 'screen')
    open('drawer', 'drawer')
    expect(press()).toBe(true)
    expect(closed).toEqual(['drawer'])
    press()
    expect(closed).toEqual(['drawer', 'picture'])
  })

  it('closes the drawer first even when the screen opened after it, as a picture finishing loading does', () => {
    const { open, press, closed } = page()
    open('drawer', 'drawer')
    open('menu', 'menu')
    open('picture', 'screen')
    press()
    press()
    press()
    expect(closed).toEqual(['drawer', 'menu', 'picture'])
  })

  it('closes the last opened of two screens', () => {
    const { open, press, closed } = page()
    open('all articles', 'screen')
    open('article', 'screen')
    press()
    expect(closed).toEqual(['article'])
  })

  it('leaves everything for a press already used, and for other keys', () => {
    const { open, press, closed } = page()
    open('picture', 'screen')
    press('Escape', true)
    press('Enter')
    expect(closed).toEqual([])
  })

  it('hears the page only while something is open', () => {
    const { open, press, listening } = page()
    expect(listening()).toBe(false)
    const first = open('picture', 'screen')
    const second = open('drawer', 'drawer')
    first()
    first()
    expect(listening()).toBe(true)
    second()
    expect(listening()).toBe(false)
    expect(press()).toBe(false)
  })
})

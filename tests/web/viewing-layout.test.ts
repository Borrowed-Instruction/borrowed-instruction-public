// Pull request 25 (Sahor and Justin, 2026-12-21): ← and → browsing, the opened picture's grid,
// and Rearrange without Colour. The files it changed are in tests/config/viewing-layout.test.ts.
import { describe, expect, it } from 'vitest'
import { layoutField, type LayoutImage } from '../../src/web/design-system/Board/layout'
import { arrowStep, isTyping, neighbour, type ArrowEvent } from '../../src/web/screens/focus/browse'

const key = (name: string, over: Partial<ArrowEvent> = {}): ArrowEvent => ({
  key: name,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  repeat: false,
  target: { tagName: 'DIV' },
  ...over,
})

describe('← and →', () => {
  it('step back and forward', () => {
    expect(arrowStep(key('ArrowLeft'), false)).toBe(-1)
    expect(arrowStep(key('ArrowRight'), false)).toBe(1)
  })

  it('ignore every other key', () => {
    for (const name of ['ArrowUp', 'ArrowDown', 'Enter', 'a', 'Escape']) expect(arrowStep(key(name), false)).toBe(0)
  })

  it('do nothing while typing, so they move the cursor instead', () => {
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'textarea' }, { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }]) {
      expect(isTyping(target)).toBe(true)
      expect(arrowStep(key('ArrowRight', { target }), false)).toBe(0)
    }
    expect(isTyping({ tagName: 'BUTTON' })).toBe(false)
    expect(isTyping(null)).toBe(false)
  })

  it('do nothing with a menu or form open, or with a modifier held', () => {
    expect(arrowStep(key('ArrowRight'), true)).toBe(0)
    for (const held of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey'] as const) expect(arrowStep(key('ArrowLeft', { [held]: true }), false)).toBe(0)
  })

  it('step once however long the key is held, so a held key can\'t flood the API', () => {
    expect(arrowStep(key('ArrowRight', { repeat: true }), false)).toBe(0)
  })

  it('move along the order and stop at its ends', () => {
    const order = [7, 3, 9]
    expect(neighbour(order, 3, 1)).toBe(9)
    expect(neighbour(order, 3, -1)).toBe(7)
    expect(neighbour(order, 7, -1)).toBeNull()
    expect(neighbour(order, 9, 1)).toBeNull()
  })

  it('have no order for a picture that is not in it', () => {
    expect(neighbour([7, 3, 9], 4, 1)).toBeNull()
    expect(neighbour([], 4, -1)).toBeNull()
  })
})

describe('Rearrange', () => {
  it('still lays a field out in every remaining mode', () => {
    const images: LayoutImage[] = [1, 2, 3, 4].map((id) => ({ id, src: '', ratio: 1, title: 'T' + (5 - id), date: '19' + (80 + id) }))
    for (const mode of ['random', 'name', 'time'] as const) {
      const { pieces } = layoutField(images, { width: 1000, cols: 12, seed: 7, mode })
      expect(pieces.map((p) => p.id).sort()).toEqual([1, 2, 3, 4])
    }
  })
})

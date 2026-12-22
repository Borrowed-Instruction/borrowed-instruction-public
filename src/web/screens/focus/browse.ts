// Browsing with ← and → while a picture is open (pull request 25, Justin's point from 2026-12-21).
// The order is the one the pictures have on the screen the picture was opened from (a field's board
// or My field's, read left to right, top to bottom). Pictures opened from anywhere else have no order,
// so the arrows do nothing there.

/** What the keyboard handler needs of an event, so the rules can be tested without a browser. */
export type ArrowEvent = {
  readonly key: string
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  /** The key is being held down. */
  readonly repeat: boolean
  readonly target: unknown
}

/** Whether the focus is somewhere text is typed: the arrows then move the cursor. */
export function isTyping(target: unknown): boolean {
  if (typeof target !== 'object' || target === null) return false
  const element = target as { tagName?: unknown; isContentEditable?: unknown }
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : ''
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable === true
}

/**
 * -1 for ←, 1 for →, and 0 for anything else: another key, a modifier held (the browser's own
 * shortcuts), typing in a box, or something open or half-written on the picture (`blocked`). A key
 * held down steps once: each step asks the API for a picture.
 */
export function arrowStep(event: ArrowEvent, blocked: boolean): -1 | 0 | 1 {
  if (blocked || event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return 0
  if (isTyping(event.target)) return 0
  if (event.key === 'ArrowLeft') return -1
  if (event.key === 'ArrowRight') return 1
  return 0
}

/** The picture a step away in `order`, or null at either end or when the picture isn't in it. */
export function neighbour(order: readonly number[], current: number, step: -1 | 1): number | null {
  const at = order.indexOf(current)
  if (at < 0) return null
  return order[at + step] ?? null
}

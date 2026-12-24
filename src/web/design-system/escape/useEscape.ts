import { useEffect, useRef } from 'react'
import { EscapeStack, type EscapeLayer } from './escape-stack'

/* On the document, after React's own handlers: a field that closes its suggestions on Escape stops it there. */
const stack = new EscapeStack((heard) => {
  document.addEventListener('keydown', heard)
  return () => document.removeEventListener('keydown', heard)
})

/**
 * Closes a screen, a menu or a drawer on Escape. Use this, never a listener of its own: one press
 * then closes only what's on top (escape-stack.ts; tests/config/keys.test.ts checks).
 */
export function useEscape(layer: EscapeLayer, close: () => void, open = true): void {
  // The latest `close`, so a new one each render doesn't move this up the stack.
  const latest = useRef(close)
  useEffect(() => {
    latest.current = close
  })

  useEffect(() => {
    if (!open) return
    return stack.add(layer, () => latest.current())
  }, [layer, open])
}

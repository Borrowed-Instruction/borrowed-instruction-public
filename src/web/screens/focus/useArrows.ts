import { useEffect } from 'react'
import { arrowStep } from './browse'

/**
 * ← and → while a picture is open or opening (browse.ts). `blocked` is asked at each press: something
 * open or half-written on the picture keeps it there. Not given `onStep`, it hears nothing.
 */
export function useArrows(onStep: ((step: -1 | 1) => void) | undefined, blocked: () => boolean): void {
  useEffect(() => {
    if (!onStep) return
    const onKey = (e: KeyboardEvent) => {
      const step = arrowStep(e, blocked())
      if (step === 0) return
      e.preventDefault()
      onStep(step)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
}

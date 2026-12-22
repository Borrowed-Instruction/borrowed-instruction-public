// A label box that stops at three words (Sahor, 2026-12-21), used on an opened picture, in the upload
// panel and in Reading Mode. The rule is in src/shared/labels.ts; this only applies it as people type.
import { useRef, useState, type ChangeEvent, type CompositionEvent } from 'react'
import { labelBoxChange } from '../../shared/labels'

export function useLabelBox() {
  const [value, setValue] = useState('')
  const [refused, setRefused] = useState(false)
  // What the box held when an input method started writing a character: its half-written text isn't judged.
  const composing = useRef<string | null>(null)

  const take = (previous: string, next: string) => {
    const result = labelBoxChange(previous, next)
    setValue(result.value)
    setRefused(result.refused)
  }

  return {
    value,
    /** A change was just refused: say why under the box, until the text changes. */
    refused,
    /** Sets the text as it is: a suggestion picked, or the box emptied. */
    set: (next: string) => {
      setValue(next)
      setRefused(false)
    },
    /** For the input itself. `changed` is what else a change does, such as showing suggestions. */
    handlers: (changed?: () => void) => ({
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        if (composing.current === null) take(value, event.target.value)
        else setValue(event.target.value)
        changed?.()
      },
      onCompositionStart: () => {
        composing.current = value
      },
      onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => {
        const previous = composing.current ?? value
        composing.current = null
        take(previous, event.currentTarget.value)
      },
    }),
  }
}

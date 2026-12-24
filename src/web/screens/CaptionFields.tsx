// A picture's caption as the drawers ask for it: title, creator, year and location, then the link.
// Add an image and Edit details are the same fields, so they're one component.
import { useState, type ChangeEvent } from 'react'
import { Field, TextInput } from '../design-system'
import { boxProblem, captionRows, oneLine, tidied, unknownWord, type CaptionBox, type CaptionValues } from './caption-rows'
import styles from './drawer-form.module.css'

type CaptionFieldsProps = {
  /** The start of the inputs' ids. */
  id: string
  values: CaptionValues
  onChange: (box: CaptionBox, value: string) => void
  /** While it's being saved: nothing can be typed, or it would be lost when the form clears. */
  locked?: boolean
  /** What the picture says now, which is taken as it is. */
  saved?: Partial<CaptionValues>
}

export function CaptionFields({ id, values, onChange, locked = false, saved = {} }: CaptionFieldsProps) {
  // What's wrong with a box is grey while it's still being typed in, black once it's left.
  const [typingIn, setTypingIn] = useState<CaptionBox | null>(null)
  const typed = (box: CaptionBox) => (event: ChangeEvent<HTMLInputElement>) => onChange(box, oneLine(event.target.value))
  const leave = (box: CaptionBox) => () => {
    setTypingIn(null)
    const next = tidied(box, values[box], saved[box])
    if (!locked && next !== values[box]) onChange(box, next)
  }
  const said = (box: CaptionBox) => ({ note: boxProblem(box, values[box], saved[box]), problem: typingIn !== box })
  return (
    <>
      {captionRows.map(({ field, label, placeholder }) => (
        <Field key={field} label={label} htmlFor={`${id}-${field}`} {...said(field)}>
          <TextInput
            id={`${id}-${field}`}
            locked={locked}
            value={values[field]}
            placeholder={placeholder}
            onChange={typed(field)}
            // The word Unknown comes selected, so typing writes over it.
            onFocus={(e) => {
              setTypingIn(field)
              if (values[field] === unknownWord) e.currentTarget.select()
            }}
            onBlur={leave(field)}
            // Or letting the mouse go would drop the selection.
            onMouseUp={(e) => {
              if (values[field] === unknownWord) e.preventDefault()
            }}
          />
        </Field>
      ))}
      <Field label="Link" htmlFor={`${id}-link`} action={<span className={styles.optional}>optional</span>} {...said('link')}>
        <TextInput
          id={`${id}-link`}
          type="url"
          inputMode="url"
          locked={locked}
          value={values.link}
          placeholder="where the source can be found"
          onChange={typed('link')}
          onFocus={() => setTypingIn('link')}
          onBlur={leave('link')}
        />
      </Field>
    </>
  )
}

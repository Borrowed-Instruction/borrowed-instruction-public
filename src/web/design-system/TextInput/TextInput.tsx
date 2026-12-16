import type { InputHTMLAttributes } from 'react'
import styles from './TextInput.module.css'

type TextInputProps = InputHTMLAttributes<HTMLInputElement> & {
  /** Read-only, on a grey wash. */
  locked?: boolean
}

/** The one text box: a grey hairline, black while it has focus, square, BI's sans at body size. */
export function TextInput({ locked = false, type = 'text', className, ...rest }: TextInputProps) {
  return (
    <input
      type={type}
      spellCheck={false}
      autoComplete="off"
      readOnly={locked}
      className={[styles.input, locked && styles.locked, className].filter(Boolean).join(' ')}
      {...rest}
    />
  )
}

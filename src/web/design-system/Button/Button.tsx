import type { ButtonHTMLAttributes } from 'react'
import styles from './Button.module.css'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary'
  size?: 'md' | 'sm'
  full?: boolean
  /** Holds the hover look, for the chosen button in a set (the Rankings tabs). */
  pressed?: boolean
}

export function Button({ variant = 'primary', size = 'md', full = false, pressed, className, children, ...rest }: ButtonProps) {
  const classes = [styles.button, styles[variant], styles[size], full && styles.full, pressed && styles.pressed, className]
  return (
    <button type="button" aria-pressed={pressed} className={classes.filter(Boolean).join(' ')} {...rest}>
      {children}
    </button>
  )
}

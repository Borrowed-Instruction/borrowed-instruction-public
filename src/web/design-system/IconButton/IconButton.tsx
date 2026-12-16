import type { ButtonHTMLAttributes } from 'react'
import styles from './IconButton.module.css'

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { glyph: string; label: string }

/** The 32px square viewport controls: − + ◎ */
export function IconButton({ glyph, label, ...rest }: IconButtonProps) {
  return (
    <button type="button" aria-label={label} className={styles.icon} {...rest}>
      {glyph}
    </button>
  )
}

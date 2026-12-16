import type { ButtonHTMLAttributes } from 'react'
import styles from './MenuButton.module.css'

type MenuButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  open?: boolean
  size?: 'md' | 'sm'
  count?: number
  label?: string
}

/** The menu control: a hairline square holding ≡. Grey border at rest, black on hover, solid black while open. */
export function MenuButton({ open = false, size = 'md', count, label = 'Menu', ...rest }: MenuButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      className={`${styles.menu} ${styles[size]} ${count ? styles.counted : ''} ${open ? styles.open : ''}`}
      {...rest}
    >
      <span aria-hidden="true">≡</span>
      {count ? <span className={styles.count}>{count}</span> : null}
    </button>
  )
}

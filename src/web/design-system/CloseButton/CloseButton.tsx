import type { ButtonHTMLAttributes } from 'react'
import styles from './CloseButton.module.css'

/** The one close control for every panel and every box: a bare ×, no frame. Mid-grey, black on hover. */
export function CloseButton({ label = 'Close', ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & { label?: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={styles.close} {...rest}>
      ×
    </button>
  )
}

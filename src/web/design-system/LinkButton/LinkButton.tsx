import type { ButtonHTMLAttributes } from 'react'
import styles from './LinkButton.module.css'

/** An action set as an underlined word inside a line of text, such as "Login" in "Login to leave a reading." */
export function LinkButton({ children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={styles.link} {...rest}>
      {children}
    </button>
  )
}

import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { ControlIcon, type ControlIconName } from './icons'
import styles from './ControlButton.module.css'

type Shared = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  /** Held down, while what it opens is open: black, like a pressed key. */
  active?: boolean
}

type ControlButtonProps =
  | (Shared & { icon?: undefined; children: ReactNode })
  /** A drawn icon in a 32px square. The label names it for screen readers and on hover. */
  | (Shared & { icon: ControlIconName; label: string })

/** A control on a picture, built like the viewport controls: 32px high, a grey hairline that goes black on hover.
    It shows a word, or one of BI's two drawn icons (Reading Mode's Write and Skip). */
export function ControlButton(props: ControlButtonProps) {
  if (props.icon !== undefined) {
    const { icon, label, active = false, ...rest } = props
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={active}
        className={`${styles.control} ${styles.square} ${active ? styles.active : ''}`}
        {...rest}
      >
        <ControlIcon name={icon} className={styles.icon} />
      </button>
    )
  }
  const { active = false, children, ...rest } = props
  return (
    <button type="button" aria-pressed={active} className={`${styles.control} ${active ? styles.active : ''}`} {...rest}>
      {children}
    </button>
  )
}

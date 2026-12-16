import styles from './UnknownToggle.module.css'

type UnknownToggleProps = {
  on: boolean
  onToggle: () => void
  /** What the toggle marks unknown, for screen readers: "Creator unknown". */
  label: string
}

/** The small uppercase toggle beside a caption field that marks it Unknown: outlined, filled black while on. */
export function UnknownToggle({ on, onToggle, label }: UnknownToggleProps) {
  return (
    <button type="button" aria-pressed={on} aria-label={label} className={`${styles.toggle} ${on ? styles.on : ''}`} onClick={onToggle}>
      Unknown
    </button>
  )
}

import styles from './Chip.module.css'

type ChipProps = {
  /** What the chip shows: a label as it's written when space is short. */
  label: string
  /** The whole label, for the tooltip and for screen readers. */
  title?: string
  /** Shows a × that takes the chip off. */
  onRemove?: () => void
}

/** A label staged on a picture before it's added: black outline, micro text, and a × to take it off. */
export function Chip({ label, title, onRemove }: ChipProps) {
  const whole = title ?? label
  return (
    <span className={styles.chip} title={whole}>
      <span className={styles.text}>{label}</span>
      {onRemove && (
        <button type="button" className={styles.remove} onClick={onRemove} aria-label={`Remove ${whole}`}>
          ×
        </button>
      )}
    </span>
  )
}

import styles from './TagButton.module.css'
import { waitingWords } from './waiting-words'

type TagButtonProps = {
  label: string
  /** The full label, when `label` is its short form. */
  title?: string
  count?: number
  /** The field you came from, on an opened picture: shown greyed, not clickable. */
  current?: boolean
  /** A waiting label isn't open yet: a dashed box, with no count, and Justin's sentence when hovered. */
  waiting?: boolean
  onClick?: () => void
  /** Edit labels: a × beside it, to delete your own label or ask for someone else's to come off. */
  onRemove?: () => void
  /** What the × does, read out: "Delete …" or "Ask to remove …". */
  removeLabel?: string
  /** Its × is pressed: the reason box is open under it. */
  removing?: boolean
  /** Asked to come off, and waiting for the moderators: "in review" instead of ×. */
  removalRequested?: boolean
}

/** A label as a button: it leads to the label's field. With onRemove it carries a ×. */
export function TagButton({
  label,
  title,
  count,
  current = false,
  waiting = false,
  onClick,
  onRemove,
  removeLabel,
  removing = false,
  removalRequested = false,
}: TagButtonProps) {
  const name = title ?? label
  const tip =
    name +
    (waiting ? ' — ' + waitingWords : count != null ? ' — ' + count + (count === 1 ? ' image' : ' images') : '') +
    (removalRequested ? ' — removal requested' : '')
  const editing = onRemove !== undefined || removalRequested
  const main = (
    <button
      type="button"
      title={tip}
      disabled={current || waiting}
      onClick={onClick}
      className={`${styles.tag} ${editing ? styles.inBox : ''} ${current ? styles.current : ''} ${waiting || removalRequested ? styles.waiting : ''}`}
    >
      {label}
      {!waiting && count != null && <span className={styles.count}>{' (' + count + ')'}</span>}
    </button>
  )
  if (!editing) return main
  return (
    <span className={`${styles.box} ${current ? styles.boxCurrent : ''} ${waiting || removalRequested ? styles.boxDashed : ''}`}>
      {main}
      {removalRequested ? (
        <span className={styles.review}>in review</span>
      ) : (
        <button
          type="button"
          aria-label={removeLabel ?? 'Remove ' + name}
          aria-pressed={removing}
          onClick={onRemove}
          className={`${styles.remove} ${removing ? styles.removing : ''} ${current ? styles.removeCurrent : ''}`}
        >
          ×
        </button>
      )}
    </span>
  )
}

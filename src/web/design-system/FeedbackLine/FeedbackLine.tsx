import styles from './FeedbackLine.module.css'

type FeedbackLineProps = {
  text: string
  /** A field just opened: a glint sweeps across the words. */
  shine?: boolean
  onUndo?: () => void
  onRetry?: () => void
}

/** A short line beside what caused it, with UNDO or RETRY while it shows. The screen takes it away after 5 seconds. */
export function FeedbackLine({ text, shine = false, onUndo, onRetry }: FeedbackLineProps) {
  return (
    <span className={styles.line} role="status">
      <span className={shine ? styles.shine : undefined}>{text}</span>
      {onUndo && (
        <button type="button" onClick={onUndo} className={styles.action}>
          UNDO
        </button>
      )}
      {onRetry && (
        <button type="button" onClick={onRetry} className={styles.action}>
          RETRY
        </button>
      )}
    </span>
  )
}

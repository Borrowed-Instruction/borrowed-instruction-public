import { Button } from '../Button/Button'
import styles from './DuplicateNotice.module.css'

type DuplicateNoticeProps = {
  /** The picture already in the library, small; '' to show a grey plate. */
  src: string
  /** Its title, or null when it can't be shown. */
  title: string | null
  /** What to say when the title can't be shown. */
  message: string
  /** Opens the picture already in the library, where it can be seen. */
  onView?: () => void
  onChangeFile: () => void
}

/** Shown under the drop zone when the chosen picture is already in the library. Nobody replaces a picture's file
    in v1 (decided 2026-11-08), so it offers only View and Change file. */
export function DuplicateNotice({ src, title, message, onView, onChangeFile }: DuplicateNoticeProps) {
  return (
    <div className={styles.notice} role="status">
      {src ? <img className={styles.thumb} src={src} alt="" /> : <span className={styles.thumb} aria-hidden="true" />}
      <div className={styles.body}>
        <p className={styles.lead}>{title === null ? message : `Already in the library as “${title}”.`}</p>
        <p className={styles.detail}>It can&rsquo;t be added again.</p>
        <div className={styles.actions}>
          {onView && (
            <Button size="sm" variant="secondary" onClick={onView}>
              View
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={onChangeFile}>
            Change file
          </Button>
        </div>
      </div>
    </div>
  )
}

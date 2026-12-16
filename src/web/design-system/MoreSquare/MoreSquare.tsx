import styles from './MoreSquare.module.css'

/** "More" as a thumbnail-sized square, at the end of a row of thumbnails. */
export function MoreSquare({ onClick, disabled }: { onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={styles.more}>
      More
    </button>
  )
}

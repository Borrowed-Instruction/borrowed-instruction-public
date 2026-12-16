import styles from './MoreTile.module.css'

/** The last tile in the Article row: More, and how many articles there are, when that's known. */
export function MoreTile({ count, onClick, className }: { count?: number; onClick: () => void; className?: string }) {
  return (
    <button type="button" onClick={onClick} className={[styles.tile, className].filter(Boolean).join(' ')}>
      <span className={styles.more}>More</span>
      <span className={styles.count}>{'All articles' + (count == null ? '' : ' (' + count + ')')}</span>
    </button>
  )
}

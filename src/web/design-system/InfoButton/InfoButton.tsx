import styles from './InfoButton.module.css'

/** A round italic i that shows or hides a picture's details. */
export function InfoButton({ open, onClick, label = 'About this image' }: { open: boolean; onClick: () => void; label?: string }) {
  return (
    <button type="button" aria-label={label} aria-expanded={open} onClick={onClick} className={`${styles.info} ${open ? styles.open : ''}`}>
      i
    </button>
  )
}

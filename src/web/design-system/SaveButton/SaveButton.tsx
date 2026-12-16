import styles from './SaveButton.module.css'

/** Save on an opened image: keeps it in your own visual field. A black tip above says what pressing does. */
export function SaveButton({ saved, onClick }: { saved: boolean; onClick: () => void }) {
  return (
    <span className={styles.wrap}>
      <button
        type="button"
        aria-pressed={saved}
        onClick={(e) => {
          e.stopPropagation()
          onClick()
        }}
        className={`${styles.save} ${saved ? styles.saved : ''}`}
      >
        {saved ? 'Saved' : 'Save'}
      </button>
      <span aria-hidden="true" className={styles.tip}>
        {saved ? 'In your visual field. Click to remove.' : 'Keep this image in your visual field.'}
      </span>
    </span>
  )
}

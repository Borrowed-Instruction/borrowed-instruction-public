import styles from './LabelIndex.module.css'

type LabelIndexProps = {
  labels: string[]
  selected: string[]
  onToggle: (label: string) => void
}

/** The left column beside a search: every open field, A→Z. Click to add it to the search or take it out; several can be ticked at once. */
export function LabelIndex({ labels, selected, onToggle }: LabelIndexProps) {
  return (
    <nav aria-label="Open fields" className={styles.index}>
      {[...labels]
        .sort((a, b) => a.localeCompare(b))
        .map((l) => {
          const on = selected.includes(l)
          return (
            <button
              key={l}
              type="button"
              role="menuitemcheckbox"
              aria-checked={on}
              onClick={() => onToggle(l)}
              className={`${styles.item} ${on ? styles.on : ''}`}
            >
              <span aria-hidden="true" className={styles.box} />
              <span className={styles.label}>{l}</span>
            </button>
          )
        })}
    </nav>
  )
}

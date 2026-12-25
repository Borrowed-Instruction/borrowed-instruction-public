import styles from './RankSwitch.module.css'

type RankSwitchProps<Id extends string> = {
  ranks: readonly { readonly id: Id; readonly label: string }[]
  rank: Id
  onChange: (rank: Id) => void
}

/** ◀ Most Labeled ▶ between two black lines: the names slide past, and go round. */
export function RankSwitch<Id extends string>({ ranks, rank, onChange }: RankSwitchProps<Id>) {
  const index = ranks.findIndex((r) => r.id === rank)
  const step = (by: number) => onChange(ranks[(index + by + ranks.length) % ranks.length].id)
  return (
    <div className={styles.switch}>
      <button type="button" aria-label="Previous ranking" onClick={() => step(-1)} className={styles.arrow}>
        ◀
      </button>
      <div role="status" className={styles.window}>
        <div className={styles.strip} style={{ transform: `translateX(${-100 * index}%)` }}>
          {ranks.map((r) => (
            <span key={r.id} aria-hidden={r.id !== rank} className={styles.name}>
              {r.label}
            </span>
          ))}
        </div>
      </div>
      <button type="button" aria-label="Next ranking" onClick={() => step(1)} className={styles.arrow}>
        ▶
      </button>
    </div>
  )
}

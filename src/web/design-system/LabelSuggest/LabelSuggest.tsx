import styles from './LabelSuggest.module.css'

type LabelSuggestProps = {
  items: string[]
  query: string
  activeIndex: number
  onPick: (label: string) => void
  onActiveChange: (index: number) => void
}

/* Where the typed text matches: the first word that starts with it, as the suggestions are chosen.
   None when lowercasing would change the label's length, so the underline can't land on the wrong letters. */
function matchAt(label: string, query: string) {
  const s = label.toLowerCase()
  const q = query.toLowerCase()
  if (!q || s.length !== label.length) return -1
  let at = 0
  for (const part of s.split(/(\s+)/)) {
    if (part.trim() && part.startsWith(q)) return at
    at += part.length
  }
  return -1
}

/** Labels already in use that match what is being typed. Black frame, grey hairlines, the active row inverts; the typed part is underlined. */
export function LabelSuggest({ items, query, activeIndex, onPick, onActiveChange }: LabelSuggestProps) {
  if (!items.length) return null
  return (
    <div role="listbox" className={styles.list}>
      {items.map((label, i) => {
        const at = matchAt(label, query)
        return (
          <button
            key={label}
            type="button"
            role="option"
            aria-selected={i === activeIndex}
            onMouseDown={(e) => {
              e.preventDefault()
              onPick(label)
            }}
            onMouseEnter={() => onActiveChange(i)}
            className={`${styles.row} ${i === activeIndex ? styles.active : ''}`}
          >
            {at < 0 ? (
              label
            ) : (
              <>
                {label.slice(0, at)}
                <span className={styles.typed}>{label.slice(at, at + query.length)}</span>
                {label.slice(at + query.length)}
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}

import type { Definition } from '../../../shared/definitions'
import styles from './Definitions.module.css'

/** One searched label and its definition: undefined while it's being looked up, null when there's none. */
export type DefinitionRow = { term: string; definition: Definition | null | undefined }

/* The word's page on Wiktionary. The host is fixed; the term only ever fills one path segment. None if it can't be encoded. */
function wiktionaryUrl(term: string) {
  try {
    return 'https://en.wiktionary.org/wiki/' + encodeURIComponent(term.trim().replace(/\s+/g, '_')) + '#Translations'
  } catch {
    return null
  }
}

function Row({ term, definition }: DefinitionRow) {
  const inner = (
    <>
      <span className={styles.term}>{term}</span>
      {definition === undefined ? (
        <span className={styles.note}>…</span>
      ) : definition === null ? (
        <span className={styles.note}>No result</span>
      ) : (
        <>
          <span className={styles.pos}>{definition.partOfSpeech}</span>
          <span className={styles.text}>{definition.text}</span>
        </>
      )}
    </>
  )
  const url = definition ? wiktionaryUrl(term) : null
  if (!url) return <p className={styles.row}>{inner}</p>
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={'Wiktionary — ' + term} className={`${styles.row} ${styles.link}`}>
      {inner}
    </a>
  )
}

/** Dictionary lines under a search: one per searched label, each linking to that word on Wiktionary, then "or" before the field. */
export function Definitions({ rows }: { rows: DefinitionRow[] }) {
  if (!rows.length) return null
  return (
    <div className={styles.definitions}>
      <div className={styles.rows}>
        {rows.map((r) => (
          <Row key={r.term} {...r} />
        ))}
      </div>
      <div className={styles.or}>
        <span className={styles.rule} />
        <span className={styles.orWord}>or</span>
        <span className={styles.rule} />
      </div>
    </div>
  )
}

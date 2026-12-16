import styles from './SectionLink.module.css'

/** An entry in the home page's index: the current section black with a hairline beside it, the rest grey. */
export function SectionLink({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? 'page' : undefined} className={`${styles.link} ${active ? styles.active : ''}`}>
      <span aria-hidden="true" className={styles.rule} />
      {label}
    </button>
  )
}

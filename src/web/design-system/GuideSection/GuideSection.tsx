import { useState, type ReactNode } from 'react'
import styles from './GuideSection.module.css'

type GuideSectionProps = {
  num: string
  label: string
  intro: string[]
  blocks: { heading: string; paras: string[] }[]
}

/** One numbered section of the guidelines, opened and closed with + and −. */
export function GuideSection({ num, label, intro, blocks }: GuideSectionProps) {
  const [open, setOpen] = useState(false)
  return (
    <section className={styles.section}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={styles.toggle}>
        <span className={`${styles.title} ${styles.num}`}>{num}</span>
        <span className={`${styles.title} ${styles.label}`}>{label}</span>
        <span aria-hidden="true" className={`${styles.title} ${styles.sign}`}>
          {open ? '−' : '+'}
        </span>
      </button>
      {open && (
        <div className={styles.body}>
          {intro.map((p, i) => (
            <Prose key={i}>{p}</Prose>
          ))}
          {blocks.map((b) => (
            <div key={b.heading}>
              <h3 className={styles.heading}>{b.heading}</h3>
              {b.paras.map((p, i) => (
                <Prose key={i}>{p}</Prose>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function Prose({ children }: { children: ReactNode }) {
  return <p className={styles.prose}>{children}</p>
}

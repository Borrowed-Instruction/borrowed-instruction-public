import type { ReactNode } from 'react'
import styles from './Footer.module.css'

const YEAR = new Date().getFullYear()

export type FooterLink = { label: string; onClick?: () => void; href?: string }

type FooterProps = {
  name?: string
  note?: string
  groups: { title: string; links: FooterLink[] }[]
  /** A credit, on the copyright line, such as the dictionary lines' source. */
  credit?: ReactNode
  className?: string
}

function Link({ label, onClick, href }: FooterLink) {
  return href ? (
    <a href={href} className={styles.link} target={/^https?:/.test(href) ? '_blank' : undefined} rel="noreferrer">
      {label}
    </a>
  ) : (
    <button type="button" className={styles.link} onClick={onClick}>
      {label}
    </button>
  )
}

/** The foot of the home page: name and one line on the left, then a column per group, over one black hairline. */
export function Footer({ name = 'Borrowed Instruction', note, groups, credit, className }: FooterProps) {
  return (
    <footer className={`${styles.footer} ${className ?? ''}`}>
      <div className={styles.grid}>
        <div className={styles.lead}>
          <p className={styles.name}>{name}</p>
          {note && <p className={styles.note}>{note}</p>}
        </div>
        {groups.map((g) => (
          <nav key={g.title} aria-label={g.title} className={styles.group}>
            <p className={styles.head}>{g.title}</p>
            <div className={styles.links}>
              {g.links.map((l) => (
                <Link key={l.label} {...l} />
              ))}
            </div>
          </nav>
        ))}
      </div>
      <p className={styles.copyright}>
        {'© ' + YEAR + ' ' + name}
        {credit && (
          <>
            {' · '}
            {credit}
          </>
        )}
      </p>
    </footer>
  )
}

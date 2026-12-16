import styles from './PageTitle.module.css'

type PageTitleProps = { kicker?: string; title: string; subtitle?: string; meta?: string }

/** The title block every full page opens with: a kicker, the title in the serif, a subtitle and a byline, centred. */
export function PageTitle({ kicker, title, subtitle, meta }: PageTitleProps) {
  return (
    <header className={styles.header}>
      {kicker && <p className={styles.kicker}>{kicker}</p>}
      <h1 className={styles.title}>{title}</h1>
      {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      {meta && <p className={styles.meta}>{meta}</p>}
    </header>
  )
}

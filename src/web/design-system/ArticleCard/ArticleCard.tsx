import styles from './ArticleCard.module.css'

export type ArticleCardProps = {
  src?: string | null
  category: string
  title: string
  subtitle?: string
  date: string
  onOpen?: () => void
}

/** One published piece of writing: picture, then category, title, subtitle and date. */
export function ArticleCard({ src, category, title, subtitle, date, onOpen }: ArticleCardProps) {
  return (
    <article
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (onOpen && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onOpen()
        }
      }}
      className={`${styles.card} ${onOpen ? styles.open : ''}`}
    >
      <div className={styles.plate}>{src && <img src={src} alt="" loading="lazy" decoding="async" draggable={false} />}</div>
      <p className={styles.category}>{category}</p>
      <h3 className={styles.title}>{title}</h3>
      {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      <p className={styles.date}>{date}</p>
    </article>
  )
}

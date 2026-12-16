import { useEffect, useRef } from 'react'
import { api } from '../../api'
import { ArticleBlock, ArticleCard, EmptyState, ExitButton, MoreTile, PageTitle } from '../../design-system'
import { toArticleBody, type Article } from '../../library'
import { useApi } from '../../useApi'
import { reveal } from '../reveal'
import { wheelPixels } from '../wheel'
import styles from './ArticleView.module.css'

type ArticleViewProps = {
  article: Article
  articles: Article[]
  onOpenArticle: (article: Article) => void
  onAll: () => void
  onClose: () => void
}

/** An article: an editorial long read over the whole page. The title block centred, a full-width lead picture, then a narrow
    reading column with pictures breaking out wider than the text, and other articles to keep reading at the end.
    The card's title shows at once; the body comes from GET /api/articles/:id. */
export function ArticleView({ article, articles, onOpenArticle, onAll, onClose }: ArticleViewProps) {
  const loaded = useApi('article:' + article.id, (signal) => api.article(article.id, { signal }))
  const body = loaded.state === 'ready' ? toArticleBody(loaded.data.article.body, loaded.data.imageHost) : []
  const pageRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const more = articles.filter((a) => a.id !== article.id).slice(0, 4)

  /* Once the body is there, its blocks rise in too as they scroll into view. */
  useEffect(
    () => (pageRef.current ? reveal(pageRef.current, 'article header > *, article > figure, article > p, article > blockquote, [data-reveal]') : undefined),
    [loaded.state],
  )

  /* Keep reading: the vertical wheel moves the row sideways until it reaches an end, then the page scrolls on. */
  useEffect(() => {
    const row = rowRef.current
    if (!row) return
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      const max = row.scrollWidth - row.clientWidth
      if ((e.deltaY > 0 && row.scrollLeft < max - 1) || (e.deltaY < 0 && row.scrollLeft > 1)) {
        e.preventDefault()
        row.scrollLeft += wheelPixels(e)
      }
    }
    row.addEventListener('wheel', onWheel, { passive: false })
    return () => row.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div ref={pageRef} className={styles.page}>
      <div className={styles.exitBar}>
        <div className={styles.exit}>
          <ExitButton onClick={onClose} />
        </div>
      </div>

      <article className={styles.article}>
        <PageTitle
          kicker={article.category}
          title={article.title}
          subtitle={article.subtitle}
          meta={[article.author && 'By ' + article.author, article.date].filter(Boolean).join(' — ')}
        />
        <figure className={styles.lead}>
          {article.large ? <img src={article.large} alt="" draggable={false} className={styles.leadImage} /> : <div aria-hidden="true" className={styles.leadPlate} />}
        </figure>
        {loaded.state === 'loading' && <EmptyState>Loading…</EmptyState>}
        {loaded.state === 'failed' && (
          <EmptyState>{loaded.status === 404 ? "This article isn't available any more." : "This article can't be shown right now. Try again in a moment."}</EmptyState>
        )}
        {body.map((b, i) => (
          <ArticleBlock key={i} block={b} />
        ))}
      </article>

      {more.length > 0 && (
        <section data-reveal="" className={styles.more}>
          <h2 className={styles.moreHead}>Keep reading</h2>
          <div ref={rowRef} data-reveal-row="" className={styles.row}>
            {more.map((a) => (
              <div key={a.id} className={styles.slot}>
                <ArticleCard {...a} onOpen={() => onOpenArticle(a)} />
              </div>
            ))}
            <MoreTile onClick={onAll} className={styles.moreTile} />
          </div>
        </section>
      )}
    </div>
  )
}

import styles from './ArticleBlock.module.css'

/** One block of an article's body: a paragraph, a picture, two pictures side by side, or a pull quote.
    A picture is its address, or null for a grey plate in its place. */
export type ArticleBlockData =
  | { kind: 'p'; text: string }
  | { kind: 'image'; src: string | null; caption?: string }
  | { kind: 'pair'; srcs: [string | null, string | null]; caption?: string }
  | { kind: 'quote'; text: string }

function Plate({ src, tall = false }: { src: string | null; tall?: boolean }) {
  return src ? (
    <img src={src} alt="" loading="lazy" decoding="async" draggable={false} className={styles.image} />
  ) : (
    <div aria-hidden="true" className={`${styles.plate} ${tall ? styles.tall : ''}`} />
  )
}

/** A block in an article's reading column. Text sits in a narrow column; pictures break out wider than it. */
export function ArticleBlock({ block }: { block: ArticleBlockData }) {
  switch (block.kind) {
    case 'p':
      return <p className={styles.p}>{block.text}</p>
    case 'quote':
      return (
        <blockquote className={styles.quote}>
          <p>{block.text}</p>
        </blockquote>
      )
    case 'image':
      return (
        <figure className={`${styles.figure} ${styles.single}`}>
          <Plate src={block.src} />
          {block.caption && <figcaption className={styles.caption}>{block.caption}</figcaption>}
        </figure>
      )
    case 'pair':
      return (
        <figure className={`${styles.figure} ${styles.double}`}>
          <div className={styles.pair}>
            {block.srcs.map((s, i) => (
              <Plate key={i} src={s} tall />
            ))}
          </div>
          {block.caption && <figcaption className={styles.caption}>{block.caption}</figcaption>}
        </figure>
      )
  }
}

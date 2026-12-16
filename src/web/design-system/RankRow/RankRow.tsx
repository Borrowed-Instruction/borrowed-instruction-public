import { Fragment } from 'react'
import { Thumb } from '../Thumb/Thumb'
import styles from './RankRow.module.css'

/** A picture in a ranking: `small`, when given, is the address its thumbnail loads. */
export type RankImage = { id: number; src: string; small?: string; title: string }

type RankRowProps = {
  rank: number
  /** One image, or the two images of a pair. */
  images: RankImage[]
  /** The image's labels in short form, under its title (single images only). */
  labels?: string[]
  metric: string
  last?: boolean
  onOpen?: (id: number) => void
}

/** A row in the image rankings: rank, thumbnails, titles, and the count it ranks by. */
export function RankRow({ rank, images, labels, metric, last, onOpen }: RankRowProps) {
  return (
    <div className={`${styles.row} ${images.length > 1 ? styles.pair : ''} ${last ? '' : styles.ruled}`}>
      <span className={styles.rank}>{rank}</span>
      <span className={styles.thumbs}>
        {images.map((im) => (
          <Thumb key={im.id} src={im.small || im.src} alt={im.title} onClick={onOpen && (() => onOpen(im.id))} />
        ))}
      </span>
      <span className={styles.text}>
        <span className={styles.titles}>
          {images.map((im, i) => (
            <Fragment key={im.id}>
              {i > 0 && ' / '}
              <span
                role={onOpen ? 'button' : undefined}
                tabIndex={onOpen ? 0 : undefined}
                onClick={onOpen && (() => onOpen(im.id))}
                className={onOpen ? styles.titleLink : undefined}
              >
                {im.title}
              </span>
            </Fragment>
          ))}
        </span>
        {labels && <span className={styles.labels}>{labels.join(' · ')}</span>}
      </span>
      <span className={styles.metric}>{metric}</span>
    </div>
  )
}

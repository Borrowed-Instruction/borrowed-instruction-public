import { MoreSquare } from '../MoreSquare/MoreSquare'
import type { RankImage } from '../RankRow/RankRow'
import { waitingWords } from '../TagButton/waiting-words'
import { Thumb } from '../Thumb/Thumb'
import styles from './LabelRankRow.module.css'

const THUMBS = 4

type LabelRankRowProps = {
  rank: number
  label: string
  count: number
  waiting: boolean
  images: RankImage[]
  last?: boolean
  onJump?: (label: string) => void
  onOpen?: (id: number) => void
}

/** A label in the Most Images ranking: rank, the label in the serif, as many thumbnails as fit (then More), the count. */
export function LabelRankRow({ rank, label, count, waiting, images, last, onJump, onOpen }: LabelRankRowProps) {
  const canJump = !waiting && !!onJump
  return (
    <div className={`${styles.row} ${last ? '' : styles.ruled}`}>
      <span className={styles.rank}>{rank}</span>
      <span
        role={canJump ? 'button' : undefined}
        tabIndex={canJump ? 0 : undefined}
        title={waiting ? label + ' — ' + waitingWords : label}
        onClick={canJump ? () => onJump(label) : undefined}
        className={`${styles.label} ${waiting ? styles.waiting : ''} ${canJump ? styles.jump : ''}`}
      >
        {label}
      </span>
      <span className={styles.thumbs}>
        {images.slice(0, THUMBS).map((im) => (
          <Thumb key={im.id} src={im.small || im.src} alt={im.title} onClick={onOpen && (() => onOpen(im.id))} />
        ))}
        {images.length > THUMBS && <MoreSquare disabled={waiting} onClick={onJump && (() => onJump(label))} />}
      </span>
      <span className={styles.count}>{count + (count === 1 ? ' image' : ' images')}</span>
    </div>
  )
}

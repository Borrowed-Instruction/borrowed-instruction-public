import type { CSSProperties } from 'react'
import styles from './ImagePiece.module.css'

type ImagePieceProps = {
  src: string
  /** Every size of the picture: the browser picks the one that fits `width`. */
  srcSet?: string
  title: string
  x: number
  y: number
  width: number
  height: number
  onOpen?: () => void
}

/** One picture in a field: a figure whose width is a column span, placed by the field's layout. It loads once it nears the screen. */
export function ImagePiece({ src, srcSet, title, x, y, width, height, onOpen }: ImagePieceProps) {
  return (
    <figure
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen?.()
        }
      }}
      className={styles.piece}
      style={{ '--x': x + 'px', '--y': y + 'px', '--w': width + 'px', '--h': height + 'px' } as CSSProperties}
    >
      <img
        src={src}
        srcSet={srcSet || undefined}
        sizes={srcSet ? width + 'px' : undefined}
        alt={title}
        loading="lazy"
        decoding="async"
        draggable={false}
        className={styles.image}
      />
    </figure>
  )
}

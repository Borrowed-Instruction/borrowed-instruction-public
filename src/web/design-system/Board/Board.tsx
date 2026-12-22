import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ImagePiece } from '../ImagePiece/ImagePiece'
import type { RearrangeMode } from '../RearrangeControl/RearrangeControl'
import { ladderFor, layoutField, type LayoutImage, type Piece } from './layout'
import styles from './Board.module.css'

type BoardProps<T extends LayoutImage> = {
  images: T[]
  seed: number
  mode: RearrangeMode
  /** A step on the zoom ladder: 0 is the most columns. */
  zoom: number
  /** `order` is every picture's id as the board shows them, left to right and top to bottom, for browsing. */
  onOpen?: (piece: Piece<T>, order: number[]) => void
  /** Shown instead of the field when there are no pictures. */
  empty: ReactNode
}

/** A visual field: measures its width, picks the column count, and places the pictures. */
export function Board<T extends LayoutImage>({ images, seed, mode, zoom, onOpen, empty }: BoardProps<T>) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1100)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const ladder = ladderFor(width + 60)
  const cols = ladder[Math.max(0, Math.min(ladder.length - 1, zoom))]
  const { pieces, height } = useMemo(
    () => (images.length ? layoutField(images, { width: Math.max(280, width), cols, seed, mode }) : { pieces: [], height: 300 }),
    [images, width, cols, seed, mode],
  )

  const order = useMemo(() => [...pieces].sort((a, b) => a.y - b.y || a.x - b.x).map((p) => p.id), [pieces])

  return (
    <div ref={hostRef} className={styles.board} style={{ '--board-h': (images.length ? height : 300) + 'px' } as CSSProperties}>
      {!images.length && empty}
      {pieces.map((p) => (
        <ImagePiece
          key={p.id}
          src={p.src}
          srcSet={p.srcSet}
          title={p.title}
          x={p.x}
          y={p.y}
          width={p.w}
          height={p.h}
          onOpen={onOpen && (() => onOpen(p, order))}
        />
      ))}
    </div>
  )
}

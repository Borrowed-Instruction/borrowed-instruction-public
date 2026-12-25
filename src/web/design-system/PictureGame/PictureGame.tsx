import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { waitingWords } from '../TagButton/waiting-words'
import {
  deal,
  dropBox,
  gameSize,
  keepInside,
  pieceSize,
  scatter,
  sharedLabels,
  type GameLabel,
  type GamePicture,
  type Point,
  type Rect,
  type Size,
} from './game'
import styles from './PictureGame.module.css'

type PictureGameProps = {
  /** The pictures to deal ten from. */
  pictures: GamePicture[]
  /** Every label in use. */
  labels: GameLabel[]
  /** What the pictures float over: an empty element covering the page. */
  layer: HTMLElement | null
  /** The masthead's height: pictures start below it. */
  top: number
  /** Opens an open label's field. */
  onJump?: (label: string) => void
}

const settleMs = 600
const resizeMs = 250
/** Kept clear around the row when the pictures are spread out; more above it, since About rises into place. */
const rowClear = { above: 48, below: 14 }
/** The dock's corner, at the bottom left. */
const dock = { w: 340, h: 90 }

/**
 * Ten pictures floating over the page and a row of ten boxes: pictures put in the boxes show the labels they
 * all share. Dragged by pointer; from the keyboard, Enter puts a picture in the next empty box or takes it out.
 * Nothing is saved or sent.
 */
export function PictureGame({ pictures, labels, layer, top, onJump }: PictureGameProps) {
  const [dealt] = useState(() => deal(pictures, labels, Math.random))
  const [room, setRoom] = useState<Size | null>(null)
  /** Where each picture floats, or last floated before it went in a box; none until the page is measured. */
  const [places, setPlaces] = useState<ReadonlyMap<number, Point> | null>(null)
  const [boxes, setBoxes] = useState<readonly (number | null)[]>(() => Array<number | null>(gameSize).fill(null))
  const [dragged, setDragged] = useState<{ id: number; box: number | null } | null>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const boxRefs = useRef<(HTMLDivElement | null)[]>([])
  const pieceRefs = useRef(new Map<number, HTMLButtonElement>())
  /** A picture that has just changed place: where it slides from, and whether it keeps the keyboard's focus. */
  const moved = useRef<{ id: number; from: DOMRect; focus: boolean } | null>(null)
  const stopDrag = useRef<(() => void) | null>(null)
  /** Once someone has moved a picture, the others stay where they are. */
  const touched = useRef(false)

  useEffect(() => () => stopDrag.current?.(), [])

  useLayoutEffect(() => {
    if (!layer) return
    let spreadFor: Size | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const spread = () => {
      const size = { w: layer.clientWidth, h: layer.clientHeight }
      if (size.w === 0 || size.h === 0 || !rowRef.current || touched.current) return
      spreadFor = size
      const row = rowRef.current.getBoundingClientRect()
      const rowTop = row.top - layer.getBoundingClientRect().top - rowClear.above
      const spots = scatter(
        dealt.map((p) => pieceSize(size.w, p.ratio)),
        size,
        top,
        [
          { x: 0, y: rowTop, w: size.w, h: row.height + rowClear.above + rowClear.below },
          { x: 0, y: size.h - dock.h, w: dock.w, h: dock.h },
        ],
        Math.random,
      )
      setPlaces(new Map(dealt.map((p, i) => [p.id, spots[i]])))
    }
    /* A new window size keeps the pictures inside at once, and spreads them again when it settles. */
    const measure = () => {
      const size = { w: layer.clientWidth, h: layer.clientHeight }
      if (size.w === 0 || size.h === 0) return
      setRoom(size)
      clearTimeout(timer)
      if (spreadFor === null) spread()
      else if (size.w !== spreadFor.w || size.h !== spreadFor.h) timer = setTimeout(spread, resizeMs)
    }
    const watcher = new ResizeObserver(measure)
    watcher.observe(layer)
    measure()
    return () => {
      clearTimeout(timer)
      watcher.disconnect()
    }
  }, [layer, dealt, top])

  /* A picture that went in a box or came out slides there from where it was. */
  useLayoutEffect(() => {
    const move = moved.current
    if (!move) return
    moved.current = null
    const piece = pieceRefs.current.get(move.id)
    if (!piece) return
    if (move.focus) piece.focus({ preventScroll: true })
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const to = piece.getBoundingClientRect()
    const x = move.from.left + move.from.width / 2 - (to.left + to.width / 2)
    const y = move.from.top + move.from.height / 2 - (to.top + to.height / 2)
    piece.animate([{ transform: `translate(${x}px, ${y}px) scale(${move.from.width / to.width})` }, { transform: 'none' }], {
      duration: settleMs,
      easing: 'cubic-bezier(.22,.85,.28,1)',
    })
  })

  const put = (id: number, box: number | null) => setBoxes((had) => had.map((in_, i) => (i === box ? id : in_ === id ? null : in_)))

  const startDrag = (picture: GamePicture) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !e.isPrimary || !layer || !room || stopDrag.current) return
    const { id } = picture
    const size = pieceSize(room.w, picture.ratio)
    const was = e.currentTarget.getBoundingClientRect()
    /* Held at the same point of the picture, though a boxed one is cropped and may be another size. */
    const hold = { x: ((e.clientX - was.left) / was.width) * size.w, y: ((e.clientY - was.top) / was.height) * size.h }
    /* Boxes are free or full as they were at the start, but for this picture's own. */
    const full = boxes.map((in_) => in_ !== null && in_ !== id)
    const pointer = e.pointerId
    let box: number | null = null

    const move = (clientX: number, clientY: number) => {
      const origin = layer.getBoundingClientRect()
      const at = keepInside({ x: clientX - origin.left - hold.x, y: clientY - origin.top - hold.y }, size, { w: origin.width, h: origin.height })
      const rects = boxRefs.current.map((el): Rect => {
        const r = el?.getBoundingClientRect()
        return r ? { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height } : { x: -1e6, y: -1e6, w: 0, h: 0 }
      })
      box = dropBox(rects, full, { x: at.x + size.w / 2, y: at.y + size.h / 2 })
      setPlaces((had) => new Map(had).set(id, at))
      setDragged({ id, box })
    }
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === pointer) move(ev.clientX, ev.clientY)
    }
    const onEnd = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointer) return
      stopDrag.current?.()
      setDragged(null)
      if (box === null) return
      const piece = pieceRefs.current.get(id)
      if (piece) moved.current = { id, from: piece.getBoundingClientRect(), focus: false }
      put(id, box)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    stopDrag.current = () => {
      stopDrag.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
    }
    touched.current = true
    put(id, null)
    move(e.clientX, e.clientY)
  }

  /* From the keyboard or a screen reader: into the next empty box, or out of its box. A pointer drags instead. */
  const toggle = (id: number) => {
    const piece = pieceRefs.current.get(id)
    if (!piece || dragged) return
    const box = boxes.includes(id) ? null : boxes.indexOf(null)
    if (box === -1) return
    touched.current = true
    moved.current = { id, from: piece.getBoundingClientRect(), focus: true }
    put(id, box)
  }

  const piece = (picture: GamePicture, boxed: boolean) => {
    const size = room && pieceSize(room.w, picture.ratio)
    const at = places?.get(picture.id)
    const place = !boxed && room && size && at ? { ...keepInside(at, size, room), ...size } : null
    const name = `picture ${dealt.indexOf(picture) + 1}, ${picture.title}`
    return (
      <button
        key={picture.id}
        type="button"
        ref={(el) => {
          if (el) pieceRefs.current.set(picture.id, el)
          else pieceRefs.current.delete(picture.id)
        }}
        aria-label={boxed ? `Take ${name}, out of its box` : `Put ${name}, in a box`}
        onPointerDown={startDrag(picture)}
        onClick={(e) => {
          if (e.detail === 0) toggle(picture.id)
        }}
        className={`${styles.piece} ${boxed ? styles.boxed : styles.floating} ${dragged?.id === picture.id ? styles.dragged : ''}`}
        style={{ background: picture.tone || undefined, ...(place && { left: place.x, top: place.y, width: place.w, height: place.h }) }}
      >
        <img src={picture.src} alt="" decoding="async" draggable={false} />
      </button>
    )
  }

  const inBoxes = dealt.filter((p) => boxes.includes(p.id))
  const shared = sharedLabels(inBoxes, labels)

  return (
    <div className={styles.game}>
      <div ref={rowRef} className={styles.row}>
        <div className={styles.boxes}>
          {boxes.map((id, i) => {
            const picture = dealt.find((p) => p.id === id)
            return (
              <div
                key={i}
                ref={(el) => {
                  boxRefs.current[i] = el
                }}
                className={`${styles.box} ${picture ? styles.full : ''} ${dragged?.box === i ? styles.over : ''}`}
              >
                {picture ? piece(picture, true) : 'image'}
              </div>
            )
          })}
        </div>
        <span className={styles.equals}>=</span>
        <div className={styles.result}>
          {inBoxes.length === 0 ? (
            <span className={`${styles.answer} ${styles.none}`}>label</span>
          ) : shared.length === 0 ? (
            <span className={`${styles.answer} ${styles.dashed}`}>?</span>
          ) : (
            <Answer key={shared.map((l) => l.label).join('/')} shared={shared} onJump={onJump} />
          )}
          {/* What the answer says, read out when it changes. */}
          <span role="status" className={styles.spoken}>
            {inBoxes.length === 0 ? '' : shared.length === 0 ? 'No label shared' : 'Shared: ' + shared.map((l) => l.label).join(', ')}
          </span>
        </div>
      </div>
      {layer && places && createPortal(<>{dealt.filter((p) => !boxes.includes(p.id)).map((p) => piece(p, false))}</>, layer)}
    </div>
  )
}

/** The shared labels, one at a time: ▲ and ▼ slide to the others. */
function Answer({ shared, onJump }: { shared: GameLabel[]; onJump?: (label: string) => void }) {
  const [index, setIndex] = useState(0)
  const { label, count, waiting } = shared[index]
  const step = (by: number) => setIndex((i) => (i + by + shared.length) % shared.length)
  return (
    <>
      <button
        type="button"
        disabled={waiting}
        aria-label={waiting ? label + ', ' + waitingWords : label + ', ' + count + (count === 1 ? ' image' : ' images')}
        title={label + (waiting ? ' — ' + waitingWords : '')}
        onClick={onJump && (() => onJump(label))}
        className={`${styles.answer} ${waiting ? styles.dashed : styles.open}`}
      >
        <span className={styles.reel} style={{ transform: `translateY(${-100 * index}%)` }}>
          {shared.map((l) => (
            <span key={l.label} className={styles.word}>
              <span className={styles.wordText}>{l.label}</span>
              {!l.waiting && <span className={styles.count}>({l.count})</span>}
            </span>
          ))}
        </span>
      </button>
      {shared.length > 1 && (
        <span className={styles.arrows}>
          <button type="button" aria-label="Previous label" onClick={() => step(-1)} className={styles.arrow}>
            ▲
          </button>
          <button type="button" aria-label="Next label" onClick={() => step(1)} className={styles.arrow}>
            ▼
          </button>
        </span>
      )}
    </>
  )
}

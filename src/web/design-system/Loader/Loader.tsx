import { useEffect, useRef, useState } from 'react'
import styles from './Loader.module.css'

const SLOT_W = 48
const GAP = 8
const HOLD = 600
const RUN = 2400
const FADE = 300

const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)

/** Opening: the name splits from the centre; a row of uncropped pictures, each fitted into the same small box,
    opens in the gap and flickers like slides; the page appears once both words leave. */
export function Loader({ images, onDone }: { images: string[]; onDone: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLSpanElement>(null)
  const secondRef = useRef<HTMLSpanElement>(null)
  const doneRef = useRef(onDone)
  const [frame, setFrame] = useState(0)
  const [slots] = useState(() => Math.ceil(window.innerWidth / (SLOT_W + GAP)) + 2)

  useEffect(() => {
    doneRef.current = onDone
  }, [onDone])

  /* The pictures may arrive after the opening has started: they join it without restarting it. */
  useEffect(() => {
    images.forEach((src) => {
      new Image().src = src
    })
  }, [images])

  useEffect(() => {
    const tick = setInterval(() => setFrame((f) => f + 1), 110)
    let t0: number | null = null
    let raf = 0
    const step = (now: number) => {
      if (t0 == null) t0 = now
      const t = now - t0
      const s = ease(Math.max(0, Math.min(1, (t - HOLD) / RUN))) * (window.innerWidth / 2 + 40)
      if (firstRef.current) firstRef.current.style.transform = `translateX(${-s}px)`
      if (secondRef.current) secondRef.current.style.transform = `translateX(${s}px)`
      if (boxRef.current) boxRef.current.style.width = Math.max(0, 2 * s - 16) + 'px'
      if (t > HOLD + RUN) {
        if (rootRef.current) rootRef.current.style.opacity = String(Math.max(0, 1 - (t - HOLD - RUN) / FADE))
        if (t > HOLD + RUN + FADE) {
          clearInterval(tick)
          doneRef.current()
          return
        }
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(raf)
      clearInterval(tick)
    }
  }, [])

  const n = images.length
  return (
    <div ref={rootRef} aria-label="Loading" className={styles.loader}>
      <div ref={boxRef} className={styles.box}>
        <div className={styles.row}>
          {n > 0 &&
            Array.from({ length: slots }, (_, k) => {
              /* Each slot runs its own sequence, offset and at its own pace, so the row never changes in step. */
              const pace = 1 + ((k * 7) % 3)
              return (
                <div key={k} className={styles.slot}>
                  <img src={images[(Math.floor(frame / pace) + k * 3) % n]} alt="" draggable={false} />
                </div>
              )
            })}
        </div>
      </div>
      <span ref={firstRef} className={`${styles.word} ${styles.first}`}>Borrowed</span>
      <span ref={secondRef} className={`${styles.word} ${styles.second}`}>Instruction</span>
    </div>
  )
}

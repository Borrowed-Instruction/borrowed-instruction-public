import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react'
import { labelTooLongMessage } from '../../../shared/labels'
import { CloseButton, ControlButton, ExitButton, FeedbackLine, InfoButton, LabelSuggest, matchLabels } from '../../design-system'
import { contributeApi, readingModeApi } from '../../api'
import type { DrawnImage, LibraryImage } from '../../library'
import { PictureContributions, type Contribution } from '../focus/contributing'
import { useLabelBox } from '../label-box'
import { pairIsFresh, type DrawnPair } from './drawn-pair'
import { ReadingDraws, type DrawState } from './reading-draws'
import styles from './ReadingMode.module.css'

type ReadingModeProps = {
  /** The field Reading Mode was opened in: its labels, by id and as words. None: the whole library. */
  field: { ids: number[]; words: string[] }
  /** Every label in use, for suggestions while typing one. */
  labels: string[]
  /** The signed-in person's username. */
  me: string
  /** The pair behind Home, drawn for this person, or null: Reading Mode opened from Home goes on with it. */
  pair: DrawnPair | null
  /** Told each pair shown, for Home's background. */
  onPair: (pair: DrawnPair) => void
  onExit: () => void
  onOpen: (id: number) => void
}

/** How long closing takes: --bi-delay-reading-leave, then --bi-dur-reading-page. */
const leavingMs = 900

const nothing = () => () => undefined

/** One visit's draws (reading-draws.ts), started at once, with `pair` if there is one, and dropped when Reading Mode closes. */
function useDraws(labels: number[], pair: DrawnPair | null): { draws: ReadingDraws; state: DrawState } {
  const key = labels.join(',')
  const draws = useMemo(() => new ReadingDraws(readingModeApi, key === '' ? [] : key.split(',').map(Number)), [key])
  useEffect(() => {
    void draws.open(key === '' ? pair : null)
    return () => draws.close()
  }, [draws, key, pair])
  const state = useSyncExternalStore(draws.subscribe, () => draws.state)
  return { draws, state }
}

/** The blank start of what someone has done on a drawn picture: Reading Mode shows none of it, and the API decides. */
const blankMine = { uploadedByMe: false, saved: false, flagged: false, myLabels: [], myReadings: [], liked: [], removalRequested: [], flaggedReadings: [] }

/**
 * Writing on one side: the opened picture's steps (21's contributing.ts), with what's written naming the
 * picture beside it, so the pair is recorded if the database's rule allows it.
 */
function usePairedWrite(drawn: DrawnImage | undefined, other: number | undefined, me: string): { steps: PictureContributions; state: Contribution } | null {
  const steps = useMemo(() => {
    if (drawn === undefined || other === undefined) return null
    const calls = {
      ...contributeApi,
      addLabel: (id: number, text: string) => readingModeApi.addLabel(id, text, other),
      writeReading: (id: number, text: string) => readingModeApi.writeReading(id, text, other),
    }
    const made = new PictureContributions(drawn.image.id, drawn.cached, me, calls)
    made.know({ ...blankMine, details: drawn.cached.picture })
    return made
  }, [drawn, other, me])
  useEffect(() => (steps === null ? undefined : () => steps.close()), [steps])
  const state = useSyncExternalStore(steps?.subscribe ?? nothing, () => steps?.state ?? null)
  return steps === null || state === null ? null : { steps, state }
}

const Q = (t: string) => '“' + t + '”'

/** Reading Mode: the screen split in two, each half a full-bleed picture you can pan and resize
    (smallest fits, largest fills). The server draws both (pull request 22), from the field it was opened
    in or the whole library. An explanation box at the top left; Write and Skip at the bottom right of each half. */
export function ReadingMode({ field, labels, me, pair, onPair, onExit, onOpen }: ReadingModeProps) {
  /* Only as it was on opening. An old pair is left: what's written on it might no longer count as a pair. */
  const [first] = useState(() => (pair !== null && pairIsFresh(pair, Date.now()) ? pair : null))
  const { draws, state } = useDraws(field.ids, first)
  const { status, pictures: drawnPictures, at } = state
  useEffect(() => {
    if (status === 'ready') onPair({ pictures: drawnPictures, at })
  }, [status, drawnPictures, at, onPair])
  const [showIntro, setShowIntro] = useState(true)
  const [writing, setWriting] = useState<number | null>(null)
  /* Exit fades back to the page before Reading Mode goes. */
  const [leaving, setLeaving] = useState(false)
  const leavingTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(leavingTimer.current), [])
  const leave = () => {
    if (leaving) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onExit()
      return
    }
    setWriting(null)
    setLeaving(true)
    leavingTimer.current = setTimeout(onExit, leavingMs)
  }
  const [left, right] = state.pictures
  const leftWrite = usePairedWrite(left, right?.image.id, me)
  const rightWrite = usePairedWrite(right, left?.image.id, me)

  const from = field.words.length === 0 || state.fromLibrary ? 'the library' : 'the field ' + field.words.map(Q).join(' / ')

  return (
    <div className={`${styles.reading} ${leaving ? styles.leaving : ''}`}>
      <div className={styles.veil} />
      {left && right ? (
        [left, right].map((drawn, i) => (
          <Fragment key={i}>
            {i === 1 && <div className={`${styles.divider} ${styles.late}`} />}
            <ReadingPane
              image={drawn.image}
              writing={writing === i}
              labels={labels}
              write={i === 0 ? leftWrite : rightWrite}
              skipping={state.busy}
              onWrite={() => setWriting((w) => (w === i ? null : i))}
              onSkip={() => void draws.skip(i === 0 ? 0 : 1)}
              onOpen={onOpen}
            />
          </Fragment>
        ))
      ) : (
        <p className={`${styles.tooFew} ${styles.late}`}>
          {state.status === 'loading'
            ? 'Drawing two images…'
            : state.status === 'empty'
              ? 'Reading needs at least two images in the library.'
              : (state.problem ?? "Reading Mode can't draw right now. Try again in a moment.")}
        </p>
      )}

      {showIntro && (
        <div className={`${styles.box} ${styles.intro} ${styles.late}`}>
          <p className={styles.introText}>
            Reading Mode sets two images from {from} against each other. Neither explains the other. Between them, an image may be read in ways it
            never was alone. Look. Skip. Name what you see.
          </p>
          {state.fromLibrary && field.words.length > 0 && (
            <p className={`${styles.introText} ${styles.introNote}`}>Too few images in this field for two. These are from the whole library.</p>
          )}
          <div className={styles.boxClose}>
            <CloseButton onClick={() => setShowIntro(false)} />
          </div>
        </div>
      )}
      {state.status === 'ready' && state.problem !== null && <p className={styles.problem}>{state.problem}</p>}

      <div className={`${styles.exit} ${styles.late}`}>
        <ExitButton onClick={leave} />
      </div>
    </div>
  )
}

type PaneWrite = { steps: PictureContributions; state: Contribution } | null

type ReadingPaneProps = {
  image: LibraryImage
  writing: boolean
  labels: string[]
  /** Writing on this side, once both pictures are drawn. */
  write: PaneWrite
  /** A draw is on its way: Skip waits. */
  skipping: boolean
  onWrite: () => void
  onSkip: () => void
  onOpen: (id: number) => void
}

/* One half. z runs 0 (fit) to 1 (fill). Wheel or trackpad pans; ctrl-wheel or pinch resizes; drag pans; double-click toggles fit and fill. */
function ReadingPane({ image, writing, labels, write, skipping, onWrite, onSkip, onOpen }: ReadingPaneProps) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ x: number; y: number } | null>(null)
  const [info, setInfo] = useState(false)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null)
  const [z, setZ] = useState(1)
  const [off, setOff] = useState({ x: 0.5, y: 0.5 })
  const [grabbing, setGrabbing] = useState(false)

  /* A new picture starts filled and centred, with its details hidden. */
  const [shown, setShown] = useState(image.id)
  if (shown !== image.id) {
    setShown(image.id)
    setInfo(false)
    setZ(1)
    setOff({ x: 0.5, y: 0.5 })
    setNat(null)
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => setBox({ w: el.clientWidth, h: el.clientHeight })
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const geo = useMemo(() => {
    if (!nat || !nat.w || !nat.h || !box.w || !box.h) return null
    const fitS = Math.min(box.w / nat.w, box.h / nat.h)
    const fillS = Math.max(box.w / nat.w, box.h / nat.h)
    const s = fitS + (fillS - fitS) * z
    return { dw: nat.w * s, dh: nat.h * s }
  }, [nat, box, z])

  const pan = useCallback(
    (dx: number, dy: number) => {
      if (!geo) return
      setOff((o) => ({
        x: geo.dw > box.w ? Math.min(1, Math.max(0, o.x + dx / (geo.dw - box.w))) : 0.5,
        y: geo.dh > box.h ? Math.min(1, Math.max(0, o.y + dy / (geo.dh - box.h))) : 0.5,
      }))
    },
    [geo, box],
  )

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('[data-rm-ui]')) return
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) setZ((v) => Math.min(1, Math.max(0, v - e.deltaY * 0.01)))
      else pan(e.deltaX, e.deltaY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [pan])

  const endDrag = () => {
    drag.current = null
    setGrabbing(false)
  }

  const meta = [image.source, image.date, image.location].filter(Boolean).join(' ; ')
  const placed = (
    geo
      ? { '--left': (box.w - geo.dw) * off.x + 'px', '--top': (box.h - geo.dh) * off.y + 'px', '--w': geo.dw + 'px', '--h': geo.dh + 'px' }
      : {}
  ) as CSSProperties

  return (
    <div
      ref={ref}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as Element).closest('[data-rm-ui]')) return
        drag.current = { x: e.clientX, y: e.clientY }
        setGrabbing(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        pan(drag.current.x - e.clientX, drag.current.y - e.clientY)
        drag.current = { x: e.clientX, y: e.clientY }
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={(e) => {
        if (!(e.target as Element).closest('[data-rm-ui]')) setZ((v) => (v > 0.5 ? 0 : 1))
      }}
      className={`${styles.pane} ${grabbing ? styles.grabbing : ''}`}
    >
      <img
        src={image.large || image.src}
        alt={image.title}
        draggable={false}
        onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        className={`${styles.picture} ${geo ? styles.placed : ''}`}
        style={placed}
      />
      <div data-rm-ui="" onMouseDown={(e) => e.stopPropagation()} className={`${styles.about} ${styles.late}`}>
        <InfoButton open={info} onClick={() => setInfo((v) => !v)} />
        {info && (
          <div className={styles.details}>
            <button type="button" onClick={() => onOpen(image.id)} title="Open this image" className={`${styles.detail} ${styles.title}`}>
              {image.title}
            </button>
            {meta && <span className={`${styles.detail} ${styles.meta}`}>{meta}</span>}
          </div>
        )}
      </div>
      {/* Keyed by picture, so a label or reading typed for one never carries over to the next after Skip. */}
      {writing && <WriteBox key={image.id} image={image} labels={labels} write={write} onClose={onWrite} />}
      <div data-rm-ui="" className={`${styles.controls} ${styles.late}`}>
        <ControlButton icon="write" label="Write" active={writing} onClick={onWrite} />
        <ControlButton icon="skip" label="Skip" disabled={skipping} onClick={onSkip} />
      </div>
    </div>
  )
}

type WriteBoxProps = { image: LibraryImage; labels: string[]; write: PaneWrite; onClose: () => void }

/* The same controls as an opened picture: a hairline "add a label" field with a + square, then the reading composer.
   What's written here names the picture beside it, so the pair is recorded (pull request 22). */
function WriteBox({ image, labels, write, onClose }: WriteBoxProps) {
  const box = useLabelBox()
  const label = box.value
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [hi, setHi] = useState(-1)
  const [draft, setDraft] = useState('')
  /* What's on its way: its box is locked until it's in, or what's typed meanwhile would be lost. */
  const [sending, setSending] = useState<'label' | 'reading' | null>(null)
  const hits = suggestOpen && sending !== 'label' ? matchLabels(labels, label, image.labels) : []
  const hasLabel = !!label.trim()
  const hasDraft = !!draft.trim()
  const ready = write !== null && write.state.known && sending === null
  const feedback = write?.state.feedback ?? null

  const addLabel = async (text: string) => {
    if (write === null || !text.trim() || sending !== null) return
    setSuggestOpen(false)
    setHi(-1)
    setSending('label')
    const saved = await write.steps.addLabel(text)
    setSending(null)
    if (saved) box.set('')
  }

  const leave = async () => {
    if (write === null || !draft.trim() || sending !== null) return
    setSending('reading')
    const saved = await write.steps.writeReading(draft)
    setSending(null)
    if (saved) setDraft('')
  }

  const onLabelKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && hits.length) {
      e.preventDefault()
      setHi((i) => (i + 1) % hits.length)
    } else if (e.key === 'ArrowUp' && hits.length) {
      e.preventDefault()
      setHi((i) => (i <= 0 ? hits.length : i) - 1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (hi >= 0 && hits[hi]) {
        box.set(hits[hi])
        setHi(-1)
        setSuggestOpen(false)
      } else void addLabel(label)
    } else if (e.key === 'Escape' && hits.length) {
      // Closes the suggestions only.
      e.stopPropagation()
      setSuggestOpen(false)
    }
  }

  return (
    <div data-rm-ui="" className={`${styles.box} ${styles.write}`}>
      {/* One line of feedback at a time, with UNDO or RETRY while it shows. */}
      <div className={styles.feedback} aria-live="polite">
        {feedback && (
          <FeedbackLine
            key={feedback.key}
            text={feedback.text}
            shine={feedback.shine}
            {...(feedback.undo ? { onUndo: () => void write?.steps.undo() } : {})}
            {...(feedback.retry ? { onRetry: () => void leave() } : {})}
          />
        )}
      </div>
      <div className={styles.boxClose}>
        <CloseButton onClick={onClose} />
      </div>
      <div className={styles.labelRow}>
        {hits.length > 0 && (
          <div className={styles.suggest}>
            <LabelSuggest
              items={hits}
              query={label.trim()}
              activeIndex={hi}
              onActiveChange={setHi}
              onPick={(t) => {
                box.set(t)
                setHi(-1)
                setSuggestOpen(false)
              }}
            />
          </div>
        )}
        <input
          value={label}
          {...box.handlers(() => {
            setSuggestOpen(true)
            setHi(-1)
          })}
          readOnly={sending === 'label'}
          placeholder="add a label"
          aria-label="add a label"
          spellCheck={false}
          onFocus={() => setSuggestOpen(true)}
          onBlur={() => setSuggestOpen(false)}
          onKeyDown={onLabelKey}
          className={`${styles.field} ${styles.labelField}`}
        />
        <button type="button" onClick={() => void addLabel(label)} disabled={!hasLabel || !ready} aria-label="Add label" className={`${styles.send} ${styles.add}`}>
          +
        </button>
      </div>
      {box.refused && (
        <p className={styles.refused} role="alert">
          {labelTooLongMessage}
        </p>
      )}
      <textarea
        rows={3}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        readOnly={sending === 'reading'}
        placeholder="what do you read here?"
        aria-label="what do you read here?"
        className={`${styles.field} ${styles.draft}`}
      />
      <div className={styles.leaveRow}>
        <button type="button" onClick={() => void leave()} disabled={!hasDraft || !ready} className={styles.send}>
          Leave it
        </button>
      </div>
    </div>
  )
}

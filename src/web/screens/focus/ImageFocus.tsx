import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { labelHint, labelTooLongMessage } from '../../../shared/labels'
import type { PictureAnswer } from '../../../shared/library'
import { api } from '../../api'
import {
  abbreviate,
  Button,
  Caption,
  EmptyState,
  FeedbackLine,
  FlagNote,
  LabelSuggest,
  LinkButton,
  matchLabels,
  MenuButton,
  MenuList,
  Reading,
  ReadingComposer,
  SaveButton,
  SidePanel,
  TagButton,
  useEscape,
  type MenuItem,
} from '../../design-system'
import { captionOf, timeAgo, toOpened, type OpenedImage } from '../../library'
import { useApi } from '../../useApi'
import { useLabelBox } from '../label-box'
import type { Contribution, PictureContributions, ShownLabel, ShownReading, Spot } from './contributing'
import { holdsChanges } from './details-form'
import { DetailsForm } from './DetailsForm'
import styles from './ImageFocus.module.css'
import { useArrows } from './useArrows'
import { useContributions } from './useContributions'

type ImageFocusProps = {
  opened: OpenedImage
  /** The API's answer it was made from: the labels' and readings' ids. */
  answer: PictureAnswer
  /** The signed-in person's username, or null for someone signed out. */
  me: string | null
  /** Every label in use, for the suggestions under "add a label". */
  labelsInUse: readonly string[]
  /** The field the picture was opened from, if any. */
  activeLabel?: string
  onClose: () => void
  /** ← and → (-1, 1): the picture before or after this one on the screen it was opened from. Not given where there's no order. */
  onStep?: (step: -1 | 1) => void
  onJump: (label: string) => void
  /** Someone signed out: saving, labelling, reading and liking open Login. */
  onRequireAccount: () => void
  /** Opened from Reading Mode: shown above it. */
  raised?: boolean
}

/** What's open: Flag's reason box or Delete's warning under the caption, Edit labels in the labels, or Edit details in the drawer. */
type Mode = 'flag' | 'edit' | 'details' | 'delete' | null

const signedOutLabels = (answer: PictureAnswer): ShownLabel[] => answer.labels.map((label) => ({ ...label, mine: false, requested: false }))
const signedOutReadings = (answer: PictureAnswer): ShownReading[] =>
  answer.readings.map((reading) => ({ ...reading, mine: false, liked: false, flagged: false }))

/** The opened image, over a white veil: its labels at the left, the picture and its details in the centre, its readings at the right.
    Both rails run from the picture's top to just above its caption's bottom, and scroll inside that. Edit details opens the right-hand drawer in
    the readings' place. Someone signed in can add labels and readings, like, save,
    change the picture's details, flag it or a reading on it, ask for a label to come off, and delete what they added; someone signed out is asked to
    log in. */
export function ImageFocus({ opened, answer, me, labelsInUse, activeLabel, onClose, onStep, onJump, onRequireAccount, raised = false }: ImageFocusProps) {
  const { image } = opened
  const contributions = useContributions(image.id, answer, me)
  const steps = contributions?.steps ?? null
  const state = contributions?.state ?? null
  const [mode, setMode] = useState<Mode>(null)
  const [menu, setMenu] = useState(false)
  /* The reading whose Flag box is open. */
  const [flagging, setFlagging] = useState<number | null>(null)
  const closeDetails = useCallback(() => setMode((was) => (was === 'details' ? null : was)), [])
  // Signed out with something open (from the keyboard, or a session that ran out): it closes, or the readings would stay hidden.
  if (steps === null && mode !== null) setMode(null)
  const menuRef = useRef<HTMLDivElement>(null)
  /* A reading or label typed and not sent yet: ← and → would lose it. */
  const unsent = useRef({ reading: false, label: false })
  const readingTyped = useCallback((typed: boolean) => {
    unsent.current.reading = typed
  }, [])
  const labelTyped = useCallback((typed: boolean) => {
    unsent.current.label = typed
  }, [])
  /* Where the mouse went down, so selecting text and letting go outside it doesn't close the picture. */
  const pressed = useRef<EventTarget | null>(null)

  // Details on their way, or typed and not taken: the form is kept, and the picture stays put.
  const detailsEdit = state?.detailsEdit ?? null
  const detailsHeld = holdsChanges(detailsEdit)

  // ← and → browse, but not while typing, with a menu or form open, or with anything typed and not saved.
  useArrows(onStep, () => menu || mode !== null || flagging !== null || unsent.current.reading || unsent.current.label || detailsHeld)

  // Escape closes an open menu or form first, then the picture. A drawer, or the dock's menu, closes before any of these.
  useEscape('screen', () => {
    if (menu) setMenu(false)
    else if (flagging !== null) setFlagging(null)
    else if (mode !== null) setMode(null)
    else onClose()
  })
  // Details saved: the drawer closes, if it's still open.
  if (mode === 'details' && detailsEdit?.saved) setMode(null)

  useEffect(() => {
    if (!menu) return
    const off = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener('mousedown', off)
    return () => document.removeEventListener('mousedown', off)
  }, [menu])

  // Deleted: the picture closes, and the board stays on screen.
  useEffect(() => {
    if (state?.deleted) onClose()
  }, [state?.deleted, onClose])

  const labels = state?.labels ?? signedOutLabels(answer)
  const readings = state?.readings ?? signedOutReadings(answer)
  // The details as last seen: a change made here shows before the cached answer has it.
  const caption = state ? captionOf(state.details) : image
  // The picture's shape sets its size in the container (ImageFocus.module.css).
  const shape = { '--ratio': image.ratio > 0 ? image.ratio : 1 } as CSSProperties
  // When the picture was opened: readings say how long ago they were written from then.
  const [now] = useState(() => Date.now())

  /** The feedback line, where it belongs. */
  const line = (at: Spot, onRetry?: () => void) => feedbackAt(steps, state, at, onRetry)
  /* Why details weren't saved: under the caption while the drawer is closed, for as long as they're kept. */
  const untaken = mode !== 'details' && detailsHeld && detailsEdit?.problem ? <FeedbackLine text={detailsEdit.problem} /> : null

  // One open flag each: once flagged, the menu says so, as a reading's does, rather than offering a box that won't open.
  const flag: MenuItem = state?.flagged
    ? {
        label: 'Flagged',
        onClick: () => {
          choose(null)
          steps?.alreadyFlagged()
        },
      }
    : { label: 'Flag', onClick: () => choose('flag') }
  const menuItems: MenuItem[] = state
    ? [
        ...(state.uploadedByMe ? [] : [flag]),
        { label: 'Edit labels', onClick: () => choose('edit') },
        { label: 'Edit details', onClick: () => choose('details') },
        ...(state.uploadedByMe ? [{ label: 'Delete', onClick: () => choose('delete') }] : []),
      ]
    : []
  function choose(next: Mode) {
    setMenu(false)
    setFlagging(null)
    steps?.quiet()
    if (next === 'details') steps?.openDetails()
    setMode(next)
  }

  /** A press on the picture or the empty parts around it: closes the drawer if it's open, and otherwise the picture. */
  function dismiss() {
    if (mode === 'details') closeDetails()
    else onClose()
  }

  /** The reading's ☰: Delete on your own, Flag on someone else's. */
  function readingMenu(reading: ShownReading): MenuItem[] | undefined {
    if (!steps || !state?.known) return undefined
    if (reading.mine) return [{ label: 'Delete', onClick: () => void steps.deleteReading(reading.id) }]
    if (reading.flagged) return [{ label: 'Flagged', onClick: () => steps.alreadyFlagged(reading.id) }]
    return [
      {
        label: 'Flag',
        onClick: () => {
          setMode(null)
          steps.quiet()
          setFlagging(reading.id)
        },
      },
    ]
  }

  /** Under a reading: what happened, and its Flag box while open. */
  function readingNotice(reading: ShownReading): ReactNode {
    const said = line(`reading:${reading.id}`)
    const box = steps && flagging === reading.id && !reading.flagged
    if (!box) return said
    return (
      <>
        {said}
        <ReasonBox
          sending={state?.sendingReasons.has(`reading:${reading.id}`) === true}
          onSend={(reason) => steps.flagReading(reading.id, reason)}
          onDone={() => setFlagging((was) => (was === reading.id ? null : was))}
        />
      </>
    )
  }

  return (
    <div className={`${styles.focus} ${raised ? styles.raised : ''}`}>
      <div className={styles.veil} />
      <div
        className={styles.scroller}
        data-backdrop
        // With Edit details open, a press here is dismiss()'s: the drawer mustn't close before the click, or the picture would close with it.
        data-panel-keep={mode === 'details' ? '' : undefined}
        onMouseDown={(e) => {
          pressed.current = e.target
        }}
        onClick={(e) => {
          // The empty parts around the picture, its rails and its caption.
          if (e.target === pressed.current && e.target instanceof HTMLElement && e.target.dataset.backdrop !== undefined) dismiss()
        }}
      >
        <div className={styles.stage} style={shape} data-backdrop>
          <aside className={`${styles.rail} ${styles.labels}`}>
            <p className={styles.railHead}>{labels.length + (labels.length === 1 ? ' Label' : ' Labels')}</p>
            <LabelList
              // Closing Edit labels forgets a half-written reason.
              key={mode === 'edit' ? 'edit' : 'view'}
              labels={labels}
              activeLabel={activeLabel}
              editing={mode === 'edit' && steps !== null}
              steps={steps}
              sendingReasons={state?.sendingReasons}
              onJump={onJump}
            />
            {steps && state ? (
              <LabelAdder steps={steps} state={state} labels={labels} labelsInUse={labelsInUse} feedback={line('label')} onDraft={labelTyped} />
            ) : (
              <p className={`${styles.note} ${styles.railFoot}`}>
                <LinkButton onClick={onRequireAccount}>Login</LinkButton>
                {' to propose a label.'}
              </p>
            )}
          </aside>

          <div className={styles.frame} data-backdrop>
            <img
              src={image.src}
              srcSet={image.srcSet || undefined}
              sizes={image.srcSet ? '58vw' : undefined}
              alt={caption.title}
              draggable={false}
              onClick={dismiss}
              className={styles.image}
            />
          </div>
          <div className={styles.captionRow}>
            <Caption title={caption.title} date={caption.date} location={caption.location} source={caption.source} href={caption.href} />
            <div className={styles.actions}>
              <SaveButton saved={state?.saved ?? false} onClick={steps ? () => void steps.toggleSave() : onRequireAccount} />
              <div ref={menuRef} className={styles.menuWrap}>
                {menu && <MenuList size="sm" className={styles.menu} items={menuItems} />}
                <MenuButton
                  size="sm"
                  label="More"
                  open={menu || mode !== null}
                  disabled={steps !== null && state?.known !== true}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!steps) return onRequireAccount()
                    if (mode !== null) return setMode(null)
                    setMenu((was) => !was)
                  }}
                />
              </div>
            </div>
          </div>
          {steps && state && (
            <div className={styles.forms}>
              <PictureForms
                mode={mode}
                state={state}
                steps={steps}
                feedback={line('picture') ?? untaken}
                onDone={(done) => setMode((was) => (was === done ? null : was))}
              />
            </div>
          )}

          <aside className={`${styles.rail} ${styles.readings} ${mode === 'details' ? styles.covered : ''}`}>
            <p className={styles.railHead}>{readings.length + (readings.length === 1 ? ' Reading' : ' Readings')}</p>
            <div className={`${styles.railScroll} ${styles.thread}`}>
              {line('thread') && <div className={styles.threadLine}>{line('thread')}</div>}
              {readings.map((r) => (
                <Reading
                  key={r.id}
                  author={r.author}
                  when={timeAgo(r.at, now)}
                  body={r.text}
                  likes={r.likes}
                  liked={r.liked}
                  pinned={r.pinned}
                  onLike={!steps ? onRequireAccount : r.mine || state?.uploadedByMe ? undefined : () => void steps.toggleLike(r.id)}
                  onMenu={steps ? undefined : onRequireAccount}
                  menu={readingMenu(r)}
                  notice={readingNotice(r)}
                />
              ))}
            </div>
            <div className={styles.railFoot}>
              {steps && state ? (
                <Composer steps={steps} state={state} onDraft={readingTyped} />
              ) : (
                <p className={styles.note}>
                  <LinkButton onClick={onRequireAccount}>Login</LinkButton>
                  {' to leave a reading.'}
                </p>
              )}
            </div>
          </aside>
        </div>
      </div>
      {/* Outside the scroller, which would otherwise hold the fixed drawer inside itself. */}
      {steps && state && (
        <SidePanel title="Edit details" open={mode === 'details'} onClose={closeDetails}>
          {detailsEdit && (
            <DetailsForm edit={detailsEdit} onChange={(draft) => steps.typeDetails(draft)} onSave={() => void steps.saveDetails()} />
          )}
        </SidePanel>
      )}
    </div>
  )
}

type LabelListProps = {
  labels: readonly ShownLabel[]
  activeLabel: string | undefined
  /** Edit labels is open. */
  editing: boolean
  steps: PictureContributions | null
  sendingReasons: Contribution['sendingReasons'] | undefined
  onJump: (label: string) => void
}

/** The picture's labels. In Edit labels, × deletes your own, or asks why someone else's should come off. */
function LabelList({ labels, activeLabel, editing, steps, sendingReasons, onJump }: LabelListProps) {
  const [removing, setRemoving] = useState<number | null>(null)

  return (
    <div className={`${styles.railScroll} ${styles.labelList}`}>
      {labels.map((l) => (
        <div key={l.id} className={styles.labelItem}>
          <TagButton
            label={abbreviate(l.text)}
            title={l.text}
            current={l.text === activeLabel}
            count={l.images}
            waiting={!l.open}
            onClick={() => onJump(l.text)}
            onRemove={
              editing && steps
                ? () => {
                    if (l.mine) {
                      void steps.deleteLabel(l.id)
                      return
                    }
                    setRemoving((was) => (was === l.id ? null : l.id))
                  }
                : undefined
            }
            removeLabel={l.mine ? `Delete ${l.text}` : `Ask to remove ${l.text}`}
            removing={removing === l.id}
            removalRequested={editing && l.requested && !l.mine}
          />
          {editing && steps && removing === l.id && !l.requested && !l.mine && (
            <ReasonBox
              sending={sendingReasons?.has(`removal:${l.id}`) === true}
              placeholder="why should this label come off?"
              onSend={(reason) => steps.askRemoval(l.id, reason)}
              onDone={() => setRemoving((was) => (was === l.id ? null : was))}
            />
          )}
        </div>
      ))}
      {editing && (
        <p className={styles.note}>
          Press × to delete a label you added, or to ask for someone else&rsquo;s to come off. The moderators decide; it stays until then.
        </p>
      )}
    </div>
  )
}

type LabelAdderProps = {
  steps: PictureContributions
  state: Contribution
  labels: readonly ShownLabel[]
  labelsInUse: readonly string[]
  feedback: ReactNode
  /** Whether a label is typed and not added yet. */
  onDraft: (typed: boolean) => void
}

/** "add a label", with suggestions from the labels in use, and the line that says what happened. */
function LabelAdder({ steps, state, labels, labelsInUse, feedback, onDraft }: LabelAdderProps) {
  const box = useLabelBox()
  const typed = box.value
  const [suggesting, setSuggesting] = useState(false)
  const [active, setActive] = useState(-1)
  const [sending, setSending] = useState(false)
  const onIt = useMemo(() => labels.map((l) => l.text), [labels])
  useEffect(() => onDraft(typed.trim() !== ''), [onDraft, typed])
  const hits = suggesting && !sending ? matchLabels([...labelsInUse], typed, onIt) : []

  const add = (text: string) => {
    if (sending || text.trim() === '') return
    setSending(true)
    void steps.addLabel(text).then((added) => {
      setSending(false)
      if (!added) return
      box.set('')
      setActive(-1)
    })
  }

  const onKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && hits.length) {
      event.preventDefault()
      setActive((i) => (i + 1) % hits.length)
    } else if (event.key === 'ArrowUp' && hits.length) {
      event.preventDefault()
      setActive((i) => (i <= 0 ? hits.length : i) - 1)
    } else if (event.key === 'Escape' && hits.length) {
      // Closes the suggestions, not the picture.
      event.stopPropagation()
      setSuggesting(false)
      setActive(-1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const hit = active >= 0 ? hits[active] : undefined
      if (hit !== undefined) {
        box.set(hit)
        setActive(-1)
        setSuggesting(false)
      } else {
        add(typed)
      }
    }
  }

  return (
    <form className={styles.railFoot} onSubmit={(e) => e.preventDefault()}>
      {feedback && <div className={styles.feedback}>{feedback}</div>}
      <div className={styles.labelRow}>
        <div className={styles.suggestions}>
          <LabelSuggest
            items={hits}
            query={typed.trim()}
            activeIndex={active}
            onActiveChange={setActive}
            onPick={(label) => {
              box.set(label)
              setActive(-1)
              setSuggesting(false)
            }}
          />
        </div>
        <input
          value={typed}
          disabled={!state.known}
          readOnly={sending}
          placeholder="add a label"
          aria-label="Add a label"
          spellCheck={false}
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-autocomplete="list"
          {...box.handlers(() => {
            setSuggesting(true)
            setActive(-1)
          })}
          onFocus={() => setSuggesting(true)}
          onBlur={() => setSuggesting(false)}
          onKeyDown={onKey}
          className={styles.labelInput}
        />
        <button
          type="button"
          aria-label="Add label"
          disabled={!state.known || sending || typed.trim() === ''}
          onClick={() => add(typed)}
          className={styles.labelAdd}
        >
          +
        </button>
      </div>
      {/* The refusal takes the hint's place, in the same space, so the box doesn't move as people type. */}
      <p className={`${styles.note} ${styles.labelHint} ${styles.stacked}`}>
        <span className={box.refused ? styles.unseen : undefined}>{`A label goes online at once and every curator sees it. ${labelHint}`}</span>
        <span className={styles.refused} aria-live="polite">
          {box.refused ? labelTooLongMessage : ''}
        </span>
      </p>
    </form>
  )
}

type PictureFormsProps = {
  mode: Mode
  state: Contribution
  steps: PictureContributions
  feedback: ReactNode
  /** Flag was sent, or Delete called off: closes that one, unless something else has been opened since. */
  onDone: (done: 'flag' | 'delete') => void
}

type ReasonBoxProps = {
  /** On its way, from this box or from one closed since. */
  sending: boolean
  onSend: (reason: string) => Promise<boolean>
  onDone: () => void
  placeholder?: string
}

/** A reason box with its own text, under a reading someone else wrote or under a label's ×. Each its own, so one that
    finishes sending never empties another opened meanwhile. */
function ReasonBox({ sending, onSend, onDone, placeholder }: ReasonBoxProps) {
  const [reason, setReason] = useState('')
  return (
    <FlagNote
      value={reason}
      onChange={setReason}
      placeholder={placeholder}
      sending={sending}
      onSubmit={() => {
        void onSend(reason).then((flagged) => {
          if (flagged) onDone()
        })
      }}
    />
  )
}

/** Under the caption: the feedback line, Flag's reason box and Delete's warning. */
function PictureForms({ mode, state, steps, feedback, onDone }: PictureFormsProps) {
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)
  // All of the reason box in view, Send too, however far down a long caption pushes it.
  const reveal = useCallback((box: HTMLDivElement | null) => box?.scrollIntoView({ block: 'nearest' }), [])

  return (
    <>
      {feedback && <div className={styles.under}>{feedback}</div>}
      {mode === 'flag' && !state.flagged && (
        <div ref={reveal} className={`${styles.under} ${styles.flag}`}>
          <FlagNote
            value={reason}
            onChange={setReason}
            sending={sending}
            onSubmit={() => {
              setSending(true)
              void steps.flag(reason).then((flagged) => {
                setSending(false)
                if (!flagged) return
                setReason('')
                onDone('flag')
              })
            }}
          />
        </div>
      )}
      {mode === 'delete' && (
        <div className={`${styles.under} ${styles.warning}`} role="alert">
          <p className={styles.warningText}>
            This deletes the picture for good, with everything on it: its labels and readings, other people&rsquo;s too. It can&rsquo;t be
            undone.
          </p>
          <div className={styles.warningButtons}>
            <Button
              size="sm"
              disabled={sending}
              onClick={() => {
                setSending(true)
                void steps.deletePicture().then(() => setSending(false))
              }}
            >
              Delete for good
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onDone('delete')}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

/** The reading composer: the text stays when it can't be left, and RETRY sends it again. */
function Composer({ steps, state, onDraft }: { steps: PictureContributions; state: Contribution; onDraft: (typed: boolean) => void }) {
  const [draft, setDraft] = useState('')
  useEffect(() => onDraft(draft.trim() !== ''), [onDraft, draft])
  const [sending, setSending] = useState(false)
  const leave = () => {
    if (sending) return
    setSending(true)
    void steps.writeReading(draft).then((left) => {
      setSending(false)
      if (left) setDraft('')
    })
  }
  const feedback = feedbackAt(steps, state, 'composer', leave)
  return (
    <>
      {feedback && <div className={styles.feedback}>{feedback}</div>}
      <ReadingComposer
        value={draft}
        sending={sending}
        ready={state.known}
        onChange={(text) => {
          setDraft(text)
          // RETRY was for what failed: once the text changes, Leave it sends it.
          if (state.feedback?.at === 'composer' && state.feedback.retry) steps.quiet()
        }}
        onSubmit={leave}
      />
    </>
  )
}

/** The feedback line, if it belongs at this spot. */
function feedbackAt(steps: PictureContributions | null, state: Contribution | null, at: Spot, onRetry?: () => void): ReactNode {
  const feedback = state?.feedback
  if (!steps || !feedback || feedback.at !== at) return null
  return (
    <FeedbackLine
      key={feedback.key}
      text={feedback.text}
      shine={feedback.shine}
      onUndo={feedback.undo ? () => void steps.undo() : undefined}
      onRetry={feedback.retry && onRetry ? onRetry : undefined}
    />
  )
}

type OpenedPictureProps = Omit<ImageFocusProps, 'opened' | 'answer'> & { id: number }

/** A picture being opened: loads it (GET /api/images/:id), then shows it. Loading and errors get a plain line until Justin's designs. */
export function OpenedPicture({ id, ...props }: OpenedPictureProps) {
  const loaded = useApi('picture:' + id, (signal) => api.picture(id, { signal }))
  const opened = useMemo(() => (loaded.state === 'ready' ? { opened: toOpened(loaded.data), answer: loaded.data } : null), [loaded])
  const { onClose, onStep, raised = false } = props

  // Until it's there, Escape closes it and ← → move on. Once it is, ImageFocus has both.
  useArrows(opened ? undefined : onStep, () => false)
  useEscape('screen', onClose, !opened)

  if (opened) return <ImageFocus key={id} opened={opened.opened} answer={opened.answer} {...props} />
  const line =
    loaded.state !== 'failed'
      ? 'Loading…'
      : loaded.status === 404
        ? "This picture isn't available."
        : "This picture can't be shown right now. Try again in a moment."
  return (
    <div className={`${styles.focus} ${raised ? styles.raised : ''}`}>
      <div className={styles.veil} />
      <div className={styles.scroller} onClick={onClose}>
        <div className={styles.status}>
          <EmptyState>{line}</EmptyState>
        </div>
      </div>
    </div>
  )
}

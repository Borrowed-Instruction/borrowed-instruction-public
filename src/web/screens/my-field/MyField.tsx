import type { CSSProperties, ReactNode, Ref } from 'react'
import { searchProblem } from '../../../shared/library'
import { abbreviate, Board, EmptyState, ExitButton, TagButton, type RearrangeMode } from '../../design-system'
import type { FieldResult, LibraryImage } from '../../library'
import type { Loaded } from '../../useApi'
import { myFieldMessage } from './my-field-message'
import styles from './MyField.module.css'

/** How close to the end, in pixels, the next page is asked for. */
const NEAR_END = 1200

type MyFieldProps = {
  scrollRef?: Ref<HTMLDivElement>
  /** Their saved pictures, or null before it's asked for. */
  result: Loaded<FieldResult> | null
  /** The searched terms, as typed. */
  terms: string[]
  /** A label chosen for initials that match several sentences. */
  onChoose: (term: string, label: string) => void
  /** `order`: the pictures as the board shows them, for ← and →. */
  onOpen: (id: number, order: number[]) => void
  /** Scrolled near the end: the next page, if there is one. */
  onNearEnd: () => void
  onExit: () => void
  seed: number
  mode: RearrangeMode
  zoom: number
  /** Where the content starts, below the masthead. */
  topPad: number
}

/**
 * My field (pull request 22), as in the prototype: a white page over the field, laid out as a field, with
 * the person's username before its search in the masthead and Exit at the top right.
 */
export function MyField({ scrollRef, result, terms, onChoose, onOpen, onNearEnd, onExit, seed, mode, zoom, topPad }: MyFieldProps) {
  const ready = result !== null && result.state === 'ready' ? result.data : null
  const images: LibraryImage[] = ready !== null && ready.kind === 'images' ? ready.images : []
  const searching = terms.length > 0

  let empty: ReactNode
  if (result === null || result.state === 'loading') empty = <EmptyState>Loading…</EmptyState>
  else if (result.state === 'failed') empty = <EmptyState>{searchProblem(terms) ?? "Your field can't be shown right now. Try again in a moment."}</EmptyState>
  else if (result.data.kind === 'choose') {
    const { term, options } = result.data
    empty = (
      <>
        <EmptyState>{myFieldMessage(result.data, searching)}</EmptyState>
        <div className={styles.choices}>
          {options.map((label) => (
            <TagButton key={label} label={abbreviate(label)} title={label} onClick={() => onChoose(term, label)} />
          ))}
        </div>
      </>
    )
  } else empty = <EmptyState>{myFieldMessage(result.data, searching)}</EmptyState>

  // Exit and the hint sit beside the page, not in it: the page is a layer under the masthead, and
  // they go over it.
  return (
    <>
      <div className={styles.own}>
        <div
          ref={scrollRef}
          className={styles.scroller}
          onScroll={(e) => {
            const el = e.currentTarget
            if (el.scrollTop + el.clientHeight > el.scrollHeight - NEAR_END) onNearEnd()
          }}
        >
          <div className={styles.page} style={{ '--top-pad': topPad + 'px' } as CSSProperties}>
            <Board images={images} seed={seed} mode={mode} zoom={zoom} onOpen={(p, order) => onOpen(p.id, order)} empty={empty} />
          </div>
        </div>
      </div>
      <div className={styles.exit}>
        <ExitButton onClick={onExit} />
      </div>
      {images.length > 0 && (
        <p className={styles.hint}>
          Scroll to move
          <br />
          Rearrange to re-lay the field
        </p>
      )}
    </>
  )
}

import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import type { Definition } from '../../../shared/definitions'
import { api } from '../../api'
import { abbreviate, Board, Definitions, EmptyState, LabelIndex, TagButton, waitingWords, type RearrangeMode } from '../../design-system'
import type { FieldResult, LibraryImage } from '../../library'
import type { Loaded } from '../../useApi'
import styles from './Field.module.css'

const Q = (t: string) => '“' + t + '”'

/** How close to the end of the field, in pixels, the next page is asked for. */
const NEAR_END = 1200

function message(result: FieldResult): string {
  switch (result.kind) {
    case 'images':
      return ''
    case 'waiting':
      /* Justin's wording (2026-12-13): no counts and no threshold. */
      return Q(result.label.label) + ' — ' + waitingWords
    case 'apart':
      return (
        'No picture carries ' +
        result.labels.slice(0, -1).map(Q).join(', ') +
        ' and ' +
        Q(result.labels[result.labels.length - 1] ?? '') +
        ' at once. These fields do not overlap yet. A picture given both labels would put them together.'
      )
    case 'nothing':
      return 'Nothing has been borrowed under ' + Q(result.term) + ' yet. Would you like to be the first? Add an image and it will open the field.'
    case 'choose':
      return Q(result.term) + ' could be more than one label. Choose one:'
  }
}

/* Each searched term's dictionary line (GET /api/define), looked up once and kept: undefined until it arrives, null when there's none. */
function useDefinitions(terms: string[]) {
  const [found, setFound] = useState<Record<string, Definition | null>>({})
  const asked = useRef(new Set<string>())
  useEffect(() => {
    terms.forEach((term) => {
      if (asked.current.has(term)) return
      asked.current.add(term)
      api
        .define(term)
        .then((answer) => answer.definition)
        .catch(() => null)
        .then((definition) => setFound((f) => ({ ...f, [term]: definition })))
    })
  }, [terms])
  return terms.map((term) => ({ term, definition: Object.hasOwn(found, term) ? found[term] : undefined }))
}

type FieldProps = {
  scrollRef?: Ref<HTMLDivElement>
  /** The searched terms, as typed (lowercase, without repeats). */
  terms: string[]
  /** The field, or null before the first search is sent. */
  result: Loaded<FieldResult> | null
  /** Every open field, for the index at the left. */
  openLabels: string[]
  /** The labels ticked in the index: the ones the search found. */
  selected: string[]
  onToggleLabel: (label: string) => void
  /** A label chosen for initials that match several sentences. */
  onChoose: (term: string, label: string) => void
  /** `order`: the pictures as the board shows them, for ← and →. */
  onOpen: (id: number, order: number[]) => void
  /** Scrolled near the end: the next page, if there is one. */
  onNearEnd: () => void
  seed: number
  mode: RearrangeMode
  zoom: number
  /** Where the content starts, below the masthead. */
  topPad: number
}

/** A search: the open fields listed at the left, and the pictures carrying every searched label laid out as a field. */
export function Field({ scrollRef, terms, result, openLabels, selected, onToggleLabel, onChoose, onOpen, onNearEnd, seed, mode, zoom, topPad }: FieldProps) {
  const ready = result !== null && result.state === 'ready' ? result.data : null
  const images: LibraryImage[] = ready !== null && ready.kind === 'images' ? ready.images : []
  const definitions = useDefinitions(terms)

  let empty: ReactNode
  if (result === null || result.state === 'loading') empty = <EmptyState>Loading…</EmptyState>
  else if (result.state === 'failed')
    empty = (
      <EmptyState>{result.status === 400 ? 'A search holds one to five labels.' : "This search can't be shown right now. Try again in a moment."}</EmptyState>
    )
  else if (result.data.kind === 'choose') {
    const { term, options } = result.data
    empty = (
      <>
        <EmptyState>{message(result.data)}</EmptyState>
        <div className={styles.choices}>
          {options.map((label) => (
            <TagButton key={label} label={abbreviate(label)} title={label} onClick={() => onChoose(term, label)} />
          ))}
        </div>
      </>
    )
  } else empty = <EmptyState>{message(result.data)}</EmptyState>

  return (
    <div
      ref={scrollRef}
      className={styles.scroller}
      onScroll={(e) => {
        const el = e.currentTarget
        if (el.scrollTop + el.clientHeight > el.scrollHeight - NEAR_END) onNearEnd()
      }}
    >
      <div className={styles.page} style={{ '--top-pad': topPad + 'px' } as CSSProperties}>
        <LabelIndex labels={openLabels} selected={selected} onToggle={onToggleLabel} />
        <div className={styles.main}>
          <Definitions rows={definitions} />
          <Board images={images} seed={seed} mode={mode} zoom={zoom} onOpen={(p, order) => onOpen(p.id, order)} empty={empty} />
        </div>
      </div>
      {images.length > 0 && (
        <p className={styles.hint}>
          Scroll to move
          <br />
          Rearrange to re-lay the field
        </p>
      )}
    </div>
  )
}

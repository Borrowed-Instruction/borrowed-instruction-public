import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { imageTypes, uploadLabelsMax, uploadMaxBytes } from '../../../shared/uploads'
import { api } from '../../api'
import {
  abbreviate,
  Button,
  Chip,
  Dropzone,
  DuplicateNotice,
  Field,
  LabelSuggest,
  LinkButton,
  matchLabels,
  SidePanel,
  TextInput,
  UnknownToggle,
} from '../../design-system'
import { toOpened } from '../../library'
import { useApi } from '../../useApi'
import { addLabel, savedLabel, type CaptionDraft, type CaptionField, type Following } from './upload-flow'
import { useUpload } from './useUpload'
import styles from './upload.module.css'

type UploadPanelProps = {
  open: boolean
  onClose: () => void
  /** Every label in use, for suggestions as a label is typed. */
  labelsInUse: string[]
  /** Opens a picture in the library: the one just added, or the one a duplicate matched. */
  onOpen: (id: number) => void
}

/** The caption's four fields, in the prototype's order, with its placeholders. */
const captionRows: ReadonlyArray<{ field: CaptionField; label: string; placeholder: string }> = [
  { field: 'title', label: 'Title', placeholder: 'what the picture is called' },
  { field: 'creator', label: 'Creator', placeholder: 'who made it — artist, photographer or publication' },
  { field: 'year', label: 'Year', placeholder: String(new Date().getFullYear()) },
  { field: 'location', label: 'Location', placeholder: 'where it was taken or found' },
]

const megabytes = Math.floor(uploadMaxBytes / (1024 * 1024))

/** When a field opens, without the numbers: a placeholder until Justin words it (2026-12-13). */
const fieldHint = 'A field unlocks once enough people contribute to its label.'

/** Add an image: Justin's SubmitPanel on BI's upload routes. The file is sent and checked as soon as it's chosen,
    while the caption is typed; the server decides whether it's a duplicate. Left out of v1: Replace, "Not the same"
    and the note to moderators. Wording beyond the prototype's is a placeholder until Justin's. */
export function UploadPanel({ open, onClose, labelsInUse, onOpen }: UploadPanelProps) {
  const id = useId()
  const upload = useUpload()
  const { stage, caption, labels } = upload
  const [typed, setTyped] = useState('')
  const [suggesting, setSuggesting] = useState(false)
  const [active, setActive] = useState(-1)
  const [labelProblem, setLabelProblem] = useState<string | null>(null)

  const full = labels.length >= uploadLabelsMax
  const hits = suggesting ? matchLabels(labelsInUse, typed, labels) : []

  const give = (text: string) => {
    const added = addLabel(labels, text)
    if (added === null) return
    if ('problem' in added) {
      setLabelProblem(added.problem)
      return
    }
    upload.setLabels(added.labels)
    setTyped('')
    setActive(-1)
    setLabelProblem(null)
  }

  const onLabelKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && hits.length) {
      event.preventDefault()
      setActive((i) => (i + 1) % hits.length)
    } else if (event.key === 'ArrowUp' && hits.length) {
      event.preventDefault()
      setActive((i) => (i <= 0 ? hits.length : i) - 1)
    } else if (event.key === 'Escape' && hits.length) {
      // Closes the suggestions, not the panel.
      event.stopPropagation()
      setSuggesting(false)
      setActive(-1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const hit = active >= 0 ? hits[active] : undefined
      if (hit !== undefined) {
        setTyped(hit)
        setActive(-1)
        setSuggesting(false)
      } else {
        give(typed)
      }
    }
  }

  const setField = (field: keyof CaptionDraft, value: string) => upload.setCaption((c) => ({ ...c, [field]: value }))
  const toggleUnknown = (field: CaptionField) =>
    upload.setCaption((c) => ({
      ...c,
      [field]: '',
      unknown: c.unknown.includes(field) ? c.unknown.filter((f) => f !== field) : [...c.unknown, field],
    }))

  const duplicateOf = stage.stage === 'duplicate' ? stage.duplicateOf : null
  const existing = useApi(duplicateOf === null ? null : `picture:${duplicateOf}`, (signal) => api.picture(duplicateOf ?? 0, { signal }))
  const shown = existing.state === 'ready' ? toOpened(existing.data).image : null
  /** The existing picture's own title: one marked unknown isn't named. */
  const shownTitle = existing.state === 'ready' ? existing.data.picture.title : null
  const viewer = (picture: number | null) => (picture === null ? undefined : () => onOpen(picture))

  return (
    <SidePanel title="Add an image" open={open} onClose={onClose}>
      <p className={styles.intro}>It goes into the field at once. Every curator sees what was added and can flag it for the moderators.</p>
      <Dropzone
        preview={upload.chosen?.preview ?? null}
        filename={upload.chosen?.file.name ?? null}
        accept={imageTypes.join(',')}
        hint={`JPEG, PNG or WebP, under ${megabytes} MB`}
        problem={stage.stage === 'refused' || stage.stage === 'blocked' ? stage.message : null}
        onFile={upload.choose}
      />
      {(stage.stage === 'sending' || stage.stage === 'checking') && (
        <p className={styles.checking} role="status">
          {stage.stage === 'sending' ? 'Sending the picture…' : 'Checking the library for this picture…'}
        </p>
      )}
      {stage.stage === 'failed' && (
        <p className={styles.failed} role="alert">
          {stage.message} <LinkButton onClick={upload.retry}>Try again</LinkButton>
        </p>
      )}
      {stage.stage === 'duplicate' && (
        <DuplicateNotice
          src={shown?.small ?? ''}
          title={shownTitle || null}
          message={stage.message}
          onView={shown ? viewer(stage.duplicateOf) : undefined}
          onChangeFile={upload.clearFile}
        />
      )}

      {captionRows.map(({ field, label, placeholder }) => {
        const unknown = caption.unknown.includes(field)
        return (
          <Field
            key={field}
            label={label}
            htmlFor={`${id}-${field}`}
            action={<UnknownToggle on={unknown} onToggle={() => toggleUnknown(field)} label={`${label} unknown`} />}
          >
            <TextInput
              id={`${id}-${field}`}
              locked={unknown}
              value={unknown ? 'Unknown' : caption[field]}
              placeholder={placeholder}
              maxLength={field === 'year' ? 60 : 300}
              onChange={(e) => setField(field, e.target.value)}
            />
          </Field>
        )
      })}
      <Field label="Link" htmlFor={`${id}-link`} action={<span className={styles.optional}>optional</span>}>
        <TextInput
          id={`${id}-link`}
          type="url"
          inputMode="url"
          value={caption.link}
          placeholder="where the source can be found"
          maxLength={2000}
          onChange={(e) => setField('link', e.target.value)}
        />
      </Field>

      <Field
        label="Labels"
        htmlFor={`${id}-label`}
        action={<span className={styles.count}>{`${labels.length} of ${uploadLabelsMax}`}</span>}
        note={labelProblem ?? `Each label is a visual field. ${fieldHint} A sentence keeps up to 20 words and is shown by its initials.`}
        problem={labelProblem !== null}
      >
        {labels.length > 0 && (
          <div className={styles.chips}>
            {labels.map((label, i) => {
              const saved = savedLabel(label)
              return (
                <Chip
                  key={`${label}-${i}`}
                  label={abbreviate(saved)}
                  title={saved}
                  onRemove={() => {
                    upload.setLabels(labels.filter((_, j) => j !== i))
                    setLabelProblem(null)
                  }}
                />
              )
            })}
          </div>
        )}
        <div className={styles.labelRow}>
          <TextInput
            id={`${id}-label`}
            value={typed}
            disabled={full}
            maxLength={200}
            placeholder={full ? `${uploadLabelsMax} is the limit` : 'what is it about? a word or a sentence'}
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-autocomplete="list"
            onChange={(e) => {
              setTyped(e.target.value)
              setSuggesting(true)
              setActive(-1)
              setLabelProblem(null)
            }}
            onFocus={() => setSuggesting(true)}
            onBlur={() => setSuggesting(false)}
            onKeyDown={onLabelKey}
          />
          <div className={styles.suggestions}>
            <LabelSuggest
              items={hits}
              query={typed.trim()}
              activeIndex={active}
              onActiveChange={setActive}
              onPick={(label) => {
                setTyped(label)
                setActive(-1)
                setSuggesting(false)
              }}
            />
          </div>
          <Button variant="secondary" disabled={full} onClick={() => give(typed)} aria-label="Add label" className={styles.addLabel}>
            +
          </Button>
        </div>
      </Field>

      <Button
        full
        disabled={!upload.ready || upload.adding}
        onClick={() =>
          void upload.add().then((saved) => {
            if (!saved) return
            setTyped('')
            setActive(-1)
            setLabelProblem(null)
          })
        }
      >
        Add to the field
      </Button>
      {upload.problem ? (
        <p className={styles.problem} role="alert">
          {upload.problem}
        </p>
      ) : (
        upload.chosen !== null && upload.hint !== null && <p className={styles.hint}>{upload.hint}</p>
      )}
      <StatusLine following={upload.following} onOpen={onOpen} />
    </SidePanel>
  )
}

/** The line under the button that follows the last picture added. */
function StatusLine({ following, onOpen }: { following: Following | null; onOpen: (id: number) => void }) {
  const view = (picture: number | null) =>
    picture === null ? null : (
      <>
        {' '}
        <LinkButton onClick={() => onOpen(picture)}>View</LinkButton>
      </>
    )
  let line: ReactNode = null
  if (following?.state === 'adding') line = 'Adding… It will be in the field in a moment.'
  if (following?.state === 'live') line = <>Added. It&rsquo;s in the field now.{view(following.id)}</>
  if (following?.state === 'gone') line = 'It couldn’t be added. Try adding it again.'
  if (following?.state === 'slow') line = 'It’s taking longer than usual. It will be in the field once it’s ready.'
  if (following?.state === 'duplicate') line = <>{following.message}{view(following.id)}</>
  if (following?.state === 'blocked') line = following.message
  return (
    <p className={styles.status} role="status">
      {line}
    </p>
  )
}

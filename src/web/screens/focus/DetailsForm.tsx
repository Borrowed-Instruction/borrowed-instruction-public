import { useId, useState, type FormEvent, type ReactNode } from 'react'
import type { EditDetailsInput, PictureCaption } from '../../../shared/details'
import type { CaptionField } from '../../../shared/library'
import { Button, Field, TextInput, UnknownToggle } from '../../design-system'
import { captionRows } from '../caption-rows'
import { changesIn, draftOf, hasChanges, type DetailsDraft } from './details-form'
import styles from './ImageFocus.module.css'

type DetailsFormProps = {
  details: PictureCaption
  /** Sends the changed fields. Resolves true once they're saved. */
  onSave: (change: EditDetailsInput) => Promise<boolean>
  onDone: () => void
  /** Why it wasn't saved, shown above Save. */
  feedback: ReactNode
}

/**
 * Edit details, under the caption: the upload panel's five fields, filled with what the picture says
 * now. Anyone signed in may change them (pull request 26). Save is off until something changed.
 */
export function DetailsForm({ details, onSave, onDone, feedback }: DetailsFormProps) {
  const id = useId()
  // What the picture said when the form opened: what's compared with, so a field nobody touched is never sent.
  const [from] = useState(details)
  const [draft, setDraft] = useState<DetailsDraft>(() => draftOf(details))
  const [sending, setSending] = useState(false)
  const change = changesIn(draft, from)
  const ready = hasChanges(change) && !sending

  const toggleUnknown = (field: CaptionField) =>
    setDraft((d) => ({
      ...d,
      [field]: '',
      unknown: d.unknown.includes(field) ? d.unknown.filter((f) => f !== field) : [...d.unknown, field],
    }))

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (!ready) return
    setSending(true)
    void onSave(change).then((saved) => {
      setSending(false)
      if (saved) onDone()
    })
  }

  return (
    <form className={styles.details} onSubmit={save} aria-label="Edit details">
      <p className={`${styles.note} ${styles.detailsNote}`}>Labels are changed on the left.</p>
      {captionRows.map(({ field, label, placeholder }) => {
        const unknown = draft.unknown.includes(field)
        return (
          <Field
            key={field}
            label={label}
            htmlFor={`${id}-${field}`}
            action={<UnknownToggle on={unknown} onToggle={() => toggleUnknown(field)} label={`${label} unknown`} />}
          >
            {/* No maxLength: a long paste is refused in words, never cut short. */}
            <TextInput
              id={`${id}-${field}`}
              locked={unknown}
              value={unknown ? 'Unknown' : draft[field]}
              placeholder={placeholder}
              onChange={(e) => setDraft((d) => ({ ...d, [field]: e.target.value }))}
            />
          </Field>
        )
      })}
      <Field label="Link" htmlFor={`${id}-link`} action={<span className={styles.optional}>optional</span>}>
        <TextInput
          id={`${id}-link`}
          inputMode="url"
          value={draft.link}
          placeholder="where the source can be found"
          onChange={(e) => setDraft((d) => ({ ...d, link: e.target.value }))}
        />
      </Field>
      {feedback && <div className={styles.feedback}>{feedback}</div>}
      <div className={styles.warningButtons}>
        <Button size="sm" type="submit" disabled={!ready}>
          Save
        </Button>
        <Button size="sm" variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

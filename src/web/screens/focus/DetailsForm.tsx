import { useId, type FormEvent } from 'react'
import { Button, FeedbackLine } from '../../design-system'
import { CaptionFields } from '../CaptionFields'
import { wrongBox } from '../caption-rows'
import drawerStyles from '../drawer-form.module.css'
import { changesIn, hasChanges, savedText, withField, type DetailsDraft, type DetailsEdit } from './details-form'

type DetailsFormProps = {
  /** The form as it stands, which the picture's steps keep (contributing.ts). */
  edit: DetailsEdit
  onChange: (draft: DetailsDraft) => void
  onSave: () => void
}

/**
 * Edit details, in the right-hand drawer: the Add an image drawer's fields (CaptionFields), filled with
 * what the picture says now. Anyone signed in may change them (pull request 26). Save is off until
 * something changed, and the fields are locked while it's saved. It holds nothing itself, so a drawer
 * closed and opened again shows the same save.
 */
export function DetailsForm({ edit, onChange, onSave }: DetailsFormProps) {
  const id = useId()
  const changed = hasChanges(changesIn(edit.draft, edit.from))
  const saved = savedText(edit.from)
  const ready = !edit.sending && changed && wrongBox(edit.draft, saved) === null

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (ready) onSave()
  }

  return (
    // noValidate: the link is refused in BI's words, not the browser's.
    <form onSubmit={save} aria-label="Edit details" aria-busy={edit.sending} noValidate>
      <p className={drawerStyles.intro}>Labels are changed on the left.</p>
      <CaptionFields
        id={id}
        values={edit.draft}
        onChange={(field, value) => onChange(withField(edit.draft, field, value))}
        locked={edit.sending}
        saved={saved}
      />
      <Button full type="submit" disabled={!ready}>
        {edit.sending ? 'Saving…' : 'Save'}
      </Button>
      {/* Once what was typed is put back, there's nothing it's about. */}
      {edit.problem !== null && changed && (
        <div className={drawerStyles.said}>
          <FeedbackLine text={edit.problem} />
        </div>
      )}
    </form>
  )
}

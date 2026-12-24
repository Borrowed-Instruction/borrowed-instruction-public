import { useId, useState } from 'react'
import { reasonToSave } from '../../../shared/contributing'
import { Button } from '../Button/Button'
import styles from './FlagNote.module.css'

type FlagNoteProps = {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  placeholder?: string
  /** While it's being sent: nothing can be typed, or it would be lost when the box clears. */
  sending?: boolean
}

/** The reason box under Flag, or under a label's ×. Send sits inside it, bottom right; ⌘ or Ctrl with Enter sends too. */
export function FlagNote({ value, onChange, onSubmit, placeholder = 'why should the moderators look at this?', sending = false }: FlagNoteProps) {
  const [focus, setFocus] = useState(false)
  const id = useId()
  // A reason that can't be sent says why under the box: it's never cut short.
  const checked = value.trim() === '' ? null : reasonToSave(value)
  const problem = checked !== null && 'problem' in checked ? checked.problem : null
  const ready = checked !== null && problem === null && !sending
  return (
    <>
      <div className={`${styles.note} ${focus ? styles.focus : ''}`}>
        <textarea
          rows={3}
          value={value}
          // It opens because the person asked for it, to type in at once.
          autoFocus
          placeholder={placeholder}
          aria-label={placeholder}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? undefined : id}
          readOnly={sending}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && ready) onSubmit()
          }}
          className={styles.text}
        />
        <Button size="sm" disabled={!ready} onClick={onSubmit} className={styles.send}>
          Send
        </Button>
      </div>
      {problem !== null && (
        <p id={id} className={styles.problem} aria-live="polite">
          {problem}
        </p>
      )}
    </>
  )
}

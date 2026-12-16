import { useState } from 'react'
import { reasonMaxChars } from '../../../shared/contributing'
import { Button } from '../Button/Button'
import styles from './FlagNote.module.css'

type FlagNoteProps = {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  placeholder?: string
  /** While it's being sent. */
  sending?: boolean
}

/** The reason box under Flag, or under a label's ×. Send sits inside it, bottom right; ⌘ or Ctrl with Enter sends too. */
export function FlagNote({ value, onChange, onSubmit, placeholder = 'why should the moderators look at this?', sending = false }: FlagNoteProps) {
  const [focus, setFocus] = useState(false)
  const ready = value.trim() !== '' && !sending
  return (
    <div className={`${styles.note} ${focus ? styles.focus : ''}`}>
      <textarea
        rows={3}
        value={value}
        // It opens because the person asked for it, to type in at once.
        autoFocus
        maxLength={reasonMaxChars}
        placeholder={placeholder}
        aria-label={placeholder}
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
  )
}

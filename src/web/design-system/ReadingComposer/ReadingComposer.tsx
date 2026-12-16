import { useState } from 'react'
import { Button } from '../Button/Button'
import styles from './ReadingComposer.module.css'

type ReadingComposerProps = {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  placeholder?: string
  /** While it's being sent. */
  sending?: boolean
}

/** Where a reading is written, at the foot of the readings: Leave it sends it. */
export function ReadingComposer({ value, onChange, onSubmit, placeholder = 'what do you read here?', sending = false }: ReadingComposerProps) {
  const [focus, setFocus] = useState(false)
  return (
    <div className={styles.composer}>
      <textarea
        rows={2}
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        className={`${styles.text} ${focus ? styles.focus : ''}`}
      />
      <div className={styles.foot}>
        <span className={styles.hint}>Your reading is one among many.</span>
        <Button size="sm" disabled={value.trim() === '' || sending} onClick={onSubmit}>
          Leave it
        </Button>
      </div>
    </div>
  )
}

import { useState } from 'react'
import { Button } from '../Button/Button'
import styles from './RearrangeControl.module.css'

export type RearrangeMode = 'random' | 'name' | 'time' | 'colour'

const MODES: { key: RearrangeMode; label: string }[] = [
  { key: 'random', label: 'Random' },
  { key: 'name', label: 'Name' },
  { key: 'time', label: 'Time' },
  { key: 'colour', label: 'Colour' },
]

type RearrangeControlProps = {
  mode: RearrangeMode
  onRearrange: () => void
  onModeChange: (mode: RearrangeMode) => void
}

/** Rearrange: press to reshuffle, or pick the ordering the shuffle should respect. */
export function RearrangeControl({ mode, onRearrange, onModeChange }: RearrangeControlProps) {
  const [open, setOpen] = useState(false)
  const current = MODES.find((m) => m.key === mode) ?? MODES[0]
  return (
    <div className={styles.control}>
      <Button onClick={onRearrange} className={styles.rearrange}>
        Rearrange
      </Button>
      <Button variant="secondary" onClick={() => setOpen(!open)} aria-expanded={open} className={styles.mode}>
        {current.label} ▾
      </Button>
      {open && (
        <div className={styles.menu}>
          {MODES.map((m) => (
            <button
              key={m.key}
              type="button"
              onClick={() => {
                onModeChange(m.key)
                setOpen(false)
              }}
              className={`${styles.item} ${m.key === mode ? styles.current : ''}`}
            >
              {m.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

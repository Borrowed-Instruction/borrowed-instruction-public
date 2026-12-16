import type { ReactNode } from 'react'
import styles from './Field.module.css'

type FieldProps = {
  label: string
  /** The id of the control beneath, so the label names it. */
  htmlFor: string
  /** An optional action at the right of the label row. */
  action?: ReactNode
  /** A short line under the control: a hint in grey, or, with problem, what's wrong in black. */
  note?: ReactNode
  problem?: boolean
  children: ReactNode
}

/** Label row (10px mid-grey) with an optional right-hand action, the control beneath, and an optional note under it. */
export function Field({ label, htmlFor, action, note, problem = false, children }: FieldProps) {
  return (
    <div className={styles.field}>
      <div className={styles.row}>
        <label className={styles.label} htmlFor={htmlFor}>
          {label}
        </label>
        {action}
      </div>
      {children}
      {note && (
        <p className={`${styles.note} ${problem ? styles.problem : ''}`} aria-live="polite">
          {note}
        </p>
      )}
    </div>
  )
}

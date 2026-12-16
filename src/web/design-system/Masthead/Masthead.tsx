import type { Ref } from 'react'
import { Wordmark } from '../Wordmark/Wordmark'
import styles from './Masthead.module.css'

type MastheadProps = {
  ref?: Ref<HTMLDivElement>
  value?: string
  onChange?: (value: string) => void
  onHome?: () => void
  /** What stands before the search: "Borrowed Instruction", or in My field the person's username. */
  prefix?: string
}

/** The fixed header: the wordmark and its search field, top left over every screen. */
export function Masthead({ ref, value, onChange, onHome, prefix }: MastheadProps) {
  return (
    <div ref={ref} className={styles.masthead}>
      <div className={styles.mark}>
        <Wordmark value={value} onChange={onChange} onHome={onHome} {...(prefix === undefined ? {} : { prefix })} />
      </div>
    </div>
  )
}

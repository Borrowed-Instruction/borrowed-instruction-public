import type { ReactNode } from 'react'
import styles from './Dock.module.css'

/** The fixed actions at the bottom of every screen: accounts and Rearrange at the left, the field's viewport controls at the right. */
export function Dock({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <>
      <div className={styles.dock}>{children}</div>
      {right && <div className={styles.right}>{right}</div>}
    </>
  )
}

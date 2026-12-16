import type { ReactNode } from 'react'
import styles from './EmptyState.module.css'

/** The one empty-state voice: sans body size, mid-grey, short. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <p className={styles.empty}>{children}</p>
}

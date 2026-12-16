import { ExitButton } from '../ExitButton/ExitButton'
import styles from './IndexHeader.module.css'

/** The sticky top bar of an index page: sans title at the top left, one outlined button at the right. */
export function IndexHeader({ title, onAction }: { title: string; onAction?: () => void }) {
  return (
    <div className={styles.header}>
      <h2 className={styles.title}>{title}</h2>
      {onAction && <ExitButton onClick={onAction} />}
    </div>
  )
}

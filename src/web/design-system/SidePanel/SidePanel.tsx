import { useEffect, useRef, type ReactNode } from 'react'
import { CloseButton } from '../CloseButton/CloseButton'
import styles from './SidePanel.module.css'

type SidePanelProps = {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
}

/** The 400px right-hand drawer. A press anywhere outside it closes it (except inside [data-panel-keep]), and so does Escape.
    While closed it's out of reach: nothing in it can be focused or filled in. */
export function SidePanel({ title, open, onClose, children }: SidePanelProps) {
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!open) return
    const off = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (ref.current?.contains(target) || target.closest('[data-panel-keep]')) return
      onClose()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    /* Capture phase: decide before React handlers run, while the pressed element is still in the page. */
    const timer = setTimeout(() => document.addEventListener('mousedown', off, true), 0)
    document.addEventListener('keydown', escape)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', off, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open, onClose])

  return (
    <aside ref={ref} aria-label={title} aria-hidden={!open} inert={!open} className={`${styles.panel} ${open ? styles.open : ''}`}>
      <header className={styles.header}>
        <h2 className={styles.title}>{title}</h2>
        <CloseButton onClick={onClose} />
      </header>
      <div className={styles.body}>{children}</div>
    </aside>
  )
}

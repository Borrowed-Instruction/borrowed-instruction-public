import { useEffect, useRef, useState } from 'react'
import { MenuButton, MenuList, type MenuItem } from '../../design-system'
import styles from './account.module.css'

/** The dock's ≡ for someone signed in, opening its list upwards, as in the prototype's Dock. A press outside it, or
    Escape, closes it. `count` is Activity's unseen changes, shown on ≡ (pull request 22). */
export function AccountMenu({ items, count }: { items: readonly MenuItem[]; count?: number }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const off = (event: MouseEvent) => {
      if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', off)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', off)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const pick = (item: MenuItem): MenuItem => ({
    ...item,
    onClick: () => {
      setOpen(false)
      item.onClick()
    },
  })

  return (
    <div ref={ref} className={styles.menuHolder} data-panel-keep>
      {open && <MenuList items={items.map(pick)} className={styles.menu} />}
      <MenuButton open={open} count={count || undefined} onClick={() => setOpen((was) => !was)} />
    </div>
  )
}

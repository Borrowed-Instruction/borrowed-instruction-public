import type { CSSProperties } from 'react'
import styles from './MenuList.module.css'

export type MenuItem = { label: string; count?: number; onClick: () => void }

type MenuListProps = {
  items: readonly MenuItem[]
  size?: 'md' | 'sm'
  className?: string
  style?: CSSProperties
}

/** One black-bordered box of uppercase rows split by black hairlines. A hovered row inverts. */
export function MenuList({ items, size = 'md', className, style }: MenuListProps) {
  return (
    <div role="menu" className={[styles.menu, className].filter(Boolean).join(' ')} style={style}>
      {items.map((item) => (
        <button key={item.label} type="button" role="menuitem" className={`${styles.row} ${styles[size]}`} onClick={item.onClick}>
          {item.label}
          {item.count != null && <span className={styles.count}>{item.count}</span>}
        </button>
      ))}
    </div>
  )
}

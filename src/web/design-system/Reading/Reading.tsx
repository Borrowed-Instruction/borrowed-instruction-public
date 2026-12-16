import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MenuButton } from '../MenuButton/MenuButton'
import { MenuList, type MenuItem } from '../MenuList/MenuList'
import styles from './Reading.module.css'

type ReadingProps = {
  author: string
  when: string
  body: string
  likes: number
  liked?: boolean
  /** The most-liked reading, pinned to the top of the thread. */
  pinned?: boolean
  edited?: boolean
  /** Like. Without it, the count shows with no button: on your own reading, or on a picture you added. */
  onLike?: () => void
  /** The menu beside Like, for someone signed out: it asks them to log in. */
  onMenu?: () => void
  /** The menu's rows, for someone signed in: Delete on your own reading. Without them, no menu. */
  menu?: readonly MenuItem[]
  /** A feedback line under the row. */
  notice?: ReactNode
}

/** A reading of an image: who and when, what they read in it, and its likes. Line breaks show as written. */
export function Reading({ author, when, body, likes, liked = false, pinned = false, edited = false, onLike, onMenu, menu, notice }: ReadingProps) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const hasMenu = onMenu !== undefined || (menu !== undefined && menu.length > 0)
  return (
    <article className={styles.reading}>
      <div className={styles.row}>
        <div className={styles.text}>
          <p className={styles.meta}>
            {pinned && <span className={styles.ink}>Most read · </span>}
            <span className={styles.ink}>{author}</span>
            {' ; ' + when + (edited ? ' · edited' : '')}
          </p>
          <p className={styles.body}>{body}</p>
        </div>
        <div className={styles.actions}>
          {onLike ? (
            <button type="button" onClick={onLike} aria-pressed={liked} aria-label={'Like — ' + likes} className={`${styles.like} ${liked ? styles.liked : ''}`}>
              {'Like ' + likes}
            </button>
          ) : (
            <span className={styles.likes}>{likes === 1 ? '1 like' : likes + ' likes'}</span>
          )}
          {hasMenu && (
            <div ref={menuRef} className={styles.menuWrap}>
              {open && menu && (
                <MenuList
                  size="sm"
                  className={styles.menu}
                  items={menu.map((item) => ({
                    ...item,
                    onClick: () => {
                      setOpen(false)
                      item.onClick()
                    },
                  }))}
                />
              )}
              <MenuButton
                size="sm"
                label="More"
                open={open}
                onClick={(e) => {
                  e.stopPropagation()
                  if (menu) setOpen((was) => !was)
                  else onMenu?.()
                }}
              />
            </div>
          )}
        </div>
      </div>
      {notice && <div className={styles.notice}>{notice}</div>}
    </article>
  )
}

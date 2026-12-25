import { useEffect, useState, useSyncExternalStore } from 'react'
import { toasts } from './toasts'
import styles from './Toaster.module.css'

/** Where toasts show: the bottom centre, above everything. Drawn once, by the app. */
export function Toaster() {
  const message = useSyncExternalStore(toasts.subscribe, () => toasts.state)
  /* What was last said stays in the box while it fades out. */
  const [shown, setShown] = useState(message)
  if (message !== null && message !== shown) setShown(message)

  /* Its five seconds wait while the tab is hidden. */
  useEffect(() => {
    const seen = () => (document.hidden ? toasts.hold('hidden') : toasts.release('hidden'))
    seen()
    document.addEventListener('visibilitychange', seen)
    return () => document.removeEventListener('visibilitychange', seen)
  }, [])

  return (
    <div className={styles.region} role="status">
      {/* A press on it doesn't close an open drawer (data-panel-keep). */}
      <div
        className={message ? `${styles.toast} ${styles.open}` : styles.toast}
        data-panel-keep
        onPointerEnter={() => toasts.hold('pointer')}
        onPointerLeave={() => toasts.release('pointer')}
        onFocus={() => toasts.hold('focus')}
        onBlur={() => toasts.release('focus')}
      >
        {shown && <span>{shown.text}</span>}
        {shown?.action && (
          <button
            type="button"
            className={styles.action}
            onClick={() => {
              shown.action?.run()
              toasts.dismiss()
            }}
          >
            {shown.action.label}
          </button>
        )}
      </div>
    </div>
  )
}

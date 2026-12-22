import { useState, type ReactNode } from 'react'
import { Button } from '../Button/Button'
import { FlagNote } from '../FlagNote/FlagNote'
import styles from './ReviewRow.module.css'
import { activityKindWords } from './kind-words'

/** What a change in Activity is, in words. */

export type ReviewRowProps = {
  kind: keyof typeof activityKindWords
  /** The picture at the size of a thumbnail; '' for a grey plate. */
  src: string
  title: string
  /** Creator, year and location. */
  caption: string
  /** What changed: the label added, or an upload's labels. */
  detail: readonly string[]
  /** Who did it: their username, or '' for someone whose account is gone. */
  by: string
  /** When, as people say it. */
  when: string
  flagged: boolean
  /** Without it, there's no Flag: the person's own change to a picture's details. */
  canFlag?: boolean
  onOpen: () => void
  /** Sends a flag with its reason. Resolves true once it's saved, so the reason box closes. */
  onFlag: (reason: string) => Promise<boolean>
  /** A line under the row: what happened to a flag. */
  notice?: ReactNode
}

/** One change in the Activity panel, as in the prototype. Already live; Flag sits top right and sends a reason. */
export function ReviewRow({ kind, src, title, caption, detail, by, when, flagged, canFlag = true, onOpen, onFlag, notice }: ReviewRowProps) {
  const [noting, setNoting] = useState(false)
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)

  const send = () => {
    if (reason.trim() === '' || sending) return
    setSending(true)
    void onFlag(reason).then((saved) => {
      setSending(false)
      if (saved) {
        setNoting(false)
        setReason('')
      }
    })
  }

  return (
    <div className={styles.row}>
      <div className={styles.top}>
        <button type="button" onClick={onOpen} aria-label={`Open ${title}`} className={styles.look}>
          <img src={src || undefined} alt="" className={styles.thumb} />
        </button>
        <div className={styles.body}>
          <p className={styles.meta}>{[activityKindWords[kind], by && `by ${by}`, when].filter(Boolean).join(' · ')}</p>
          <h3 className={styles.title}>{title}</h3>
          <p className={styles.caption}>
            {caption}
            {detail.map((line, index) => (
              <span key={index} className={styles.detail}>
                <br />
                {line}
              </span>
            ))}
          </p>
        </div>
        {canFlag && (
          <Button
            size="sm"
            variant={flagged || noting ? 'primary' : 'secondary'}
            aria-pressed={flagged || noting}
            aria-disabled={flagged}
            onClick={() => {
              if (!flagged) setNoting((open) => !open)
            }}
            className={flagged ? styles.flagged : undefined}
          >
            {flagged ? 'Flagged' : 'Flag'}
          </Button>
        )}
      </div>
      {notice && <div className={styles.under}>{notice}</div>}
      {noting && !flagged && (
        <div className={styles.under}>
          <FlagNote value={reason} onChange={setReason} onSubmit={send} sending={sending} />
        </div>
      )}
    </div>
  )
}

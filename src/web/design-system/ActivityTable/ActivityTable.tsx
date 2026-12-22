import { useState, type ReactNode } from 'react'
import { Button } from '../Button/Button'
import { FlagNote } from '../FlagNote/FlagNote'
import { activityKindWords } from '../ReviewRow/kind-words'
import styles from './ActivityTable.module.css'

export type ActivityTableRow = {
  key: string
  kind: keyof typeof activityKindWords
  /** When, as people say it. */
  when: string
  /** The picture at the size of a thumbnail; '' for a grey plate. */
  src: string
  title: string
  /** What changed: the label added, an upload's labels, or each detail before and after. */
  detail: readonly string[]
  /** Who did it: their username, or '' for someone whose account is gone. */
  by: string
  flagged: boolean
  /** Without it, there's no Flag: the person's own change to a picture's details. */
  canFlag?: boolean
  /** A line under the row: what happened to a flag. */
  notice?: ReactNode
}

type ActivityTableProps = {
  rows: readonly ActivityTableRow[]
  onOpen: (row: ActivityTableRow) => void
  /** Sends a flag with its reason. Resolves true once it's saved, so the reason box closes. */
  onFlag: (row: ActivityTableRow, reason: string) => Promise<boolean>
}

function Row({ row, onOpen, onFlag }: { row: ActivityTableRow; onOpen: ActivityTableProps['onOpen']; onFlag: ActivityTableProps['onFlag'] }) {
  const [noting, setNoting] = useState(false)
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)
  const open = noting && !row.flagged
  const cell = open ? `${styles.cell} ${styles.open}` : styles.cell

  const send = () => {
    if (reason.trim() === '' || sending) return
    setSending(true)
    void onFlag(row, reason).then((saved) => {
      setSending(false)
      if (saved) {
        setNoting(false)
        setReason('')
      }
    })
  }

  return (
    <>
      <tr>
        <td className={`${cell} ${styles.faint} ${styles.nowrap}`}>{row.when}</td>
        <td className={`${cell} ${styles.nowrap}`}>{activityKindWords[row.kind]}</td>
        <td className={cell}>
          <button type="button" onClick={() => onOpen(row)} className={styles.picture}>
            <img src={row.src || undefined} alt="" className={styles.thumb} />
            <span className={styles.title}>{row.title}</span>
          </button>
        </td>
        <td className={cell}>
          {row.detail.map((line, index) => (
            <div key={index} className={styles.line}>
              {line}
            </div>
          ))}
        </td>
        <td className={`${cell} ${styles.faint} ${styles.nowrap}`}>{row.by}</td>
        <td className={`${cell} ${styles.end}`}>
          {row.canFlag !== false && (
            <Button
              size="sm"
              variant={row.flagged || noting ? 'primary' : 'secondary'}
              aria-pressed={row.flagged || noting}
              aria-disabled={row.flagged}
              onClick={() => {
                if (!row.flagged) setNoting((was) => !was)
              }}
              className={row.flagged ? styles.flagged : undefined}
            >
              {row.flagged ? 'Flagged' : 'Flag'}
            </Button>
          )}
        </td>
      </tr>
      {row.notice && (
        <tr>
          <td colSpan={3} />
          <td colSpan={3} className={styles.notice}>
            {row.notice}
          </td>
        </tr>
      )}
      {open && (
        <tr>
          <td colSpan={3} className={styles.noteGap} />
          <td colSpan={3} className={styles.note}>
            <FlagNote value={reason} onChange={setReason} onSubmit={send} sending={sending} />
          </td>
        </tr>
      )}
    </>
  )
}

/** The full record of changes, one row each, newest first, as in the prototype. Columns: Time · Type · Image · Change · User · Flag. */
export function ActivityTable({ rows, onOpen, onFlag }: ActivityTableProps) {
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th className={styles.head}>Time</th>
          <th className={styles.head}>Type</th>
          <th className={styles.head}>Image</th>
          <th className={styles.head}>Change</th>
          <th className={styles.head}>User</th>
          <th className={`${styles.head} ${styles.end}`} aria-label="Flag" />
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <Row key={row.key} row={row} onOpen={onOpen} onFlag={onFlag} />
        ))}
      </tbody>
    </table>
  )
}

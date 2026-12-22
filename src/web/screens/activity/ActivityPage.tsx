import { ActivityTable, Button, EmptyState, FeedbackLine, IndexHeader, type ActivityTableRow } from '../../design-system'
import { activityPageSize } from '../../../shared/activity'
import { useActivity } from './useActivity'
import styles from './activity.module.css'

type ActivityPageProps = {
  /** Changes each time the page opens, so it loads afresh. */
  look: number
  onExit: () => void
  /** A row's picture, opened as anywhere else. */
  onOpen: (picture: number) => void
  /** The newest rows were marked seen: the count on ≡ goes. */
  onSeen: () => void
}

/**
 * The history page (pull request 22), from the prototype's ActivityPage: every change as a table row,
 * newest first, 50 at a time. Opens like an index page: a white page, Exit at the top right.
 */
export function ActivityPage({ look, onExit, onOpen, onSeen }: ActivityPageProps) {
  const activity = useActivity(look, activityPageSize, onSeen)
  const state = activity?.state ?? null
  const rows: ActivityTableRow[] = (state?.rows ?? []).map((r) => {
    const notice = state?.notices[r.key]
    return {
    key: r.key,
    kind: r.kind,
    when: r.when,
    src: r.src,
    title: r.title,
    detail: r.detail,
    by: r.by,
    flagged: r.flagged,
    canFlag: r.canFlag,
    notice: notice === undefined ? undefined : <FeedbackLine text={notice.text} />,
    }
  })
  const pictureOf = (key: string) => state?.rows.find((r) => r.key === key)?.picture

  return (
    <div className={styles.page}>
      <IndexHeader title="Activity" onAction={onExit} />
      <div className={styles.pageBody}>
        {state === null || state.status === 'loading' ? (
          <p className={styles.nothing}>Loading…</p>
        ) : state.status === 'failed' ? (
          <EmptyState>Activity can't be shown right now. Try again in a moment.</EmptyState>
        ) : rows.length === 0 ? (
          <p className={styles.nothing}>Nothing yet.</p>
        ) : (
          <ActivityTable
            rows={rows}
            onOpen={(row) => {
              const picture = pictureOf(row.key)
              if (picture !== undefined) onOpen(picture)
            }}
            onFlag={(row, reason) => activity?.list.flag(row.key, reason) ?? Promise.resolve(false)}
          />
        )}
        {state !== null && state.next !== null && (
          <div className={styles.viewAll}>
            <Button variant="secondary" disabled={state.more} onClick={() => void activity?.list.loadMore()}>
              More
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

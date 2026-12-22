import { Button, EmptyState, FeedbackLine, ReviewRow, SidePanel } from '../../design-system'
import type { ActivityRow } from '../../library'
import { activityPanelSize } from '../../../shared/activity'
import { useActivity } from './useActivity'
import styles from './activity.module.css'

type ActivityPanelProps = {
  /** Changes each time the panel opens, so it loads afresh; null while it's closed. */
  look: number | null
  onClose: () => void
  /** A row's picture, opened as anywhere else. */
  onOpen: (picture: number) => void
  onViewAll: () => void
  /** The newest rows were marked seen: the count on ≡ goes. */
  onSeen: () => void
}

/**
 * Activity (pull request 22), from the prototype's CuratorPanel: what changed in the library, newest
 * first, one column. The newest 20; the rest on the history page.
 */
export function ActivityPanel({ look, onClose, onOpen, onViewAll, onSeen }: ActivityPanelProps) {
  const activity = useActivity(look, activityPanelSize, onSeen)
  const state = activity?.state ?? null

  const row = (r: ActivityRow) => {
    const notice = state?.notices[r.key]
    return (
    <ReviewRow
      key={r.key}
      kind={r.kind}
      src={r.src}
      title={r.title}
      caption={r.caption}
      detail={r.detail}
      by={r.by}
      when={r.when}
      flagged={r.flagged}
      canFlag={r.canFlag}
      notice={notice === undefined ? undefined : <FeedbackLine text={notice.text} />}
      onOpen={() => onOpen(r.picture)}
      onFlag={(reason) => activity?.list.flag(r.key, reason) ?? Promise.resolve(false)}
    />
    )
  }

  return (
    <SidePanel title="Activity" open={look !== null} onClose={onClose}>
      <p className={styles.intro}>
        Every change goes online at once. This is what the community added and changed, newest first. Flag anything the moderators should look at.
      </p>
      {state === null || state.status === 'loading' ? (
        <p className={styles.nothing}>Loading…</p>
      ) : state.status === 'failed' ? (
        <EmptyState>Activity can't be shown right now. Try again in a moment.</EmptyState>
      ) : state.rows.length === 0 ? (
        <p className={styles.nothing}>Nothing yet.</p>
      ) : (
        state.rows.map(row)
      )}
      <div className={styles.viewAll}>
        <Button variant="secondary" onClick={onViewAll}>
          View all activity
        </Button>
      </div>
    </SidePanel>
  )
}

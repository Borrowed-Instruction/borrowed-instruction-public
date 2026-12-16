import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { contributeApi, curatorApi } from '../../api'
import { ActivityList, type ActivityState } from './activity'

const calls = { activity: curatorApi.activity, seen: curatorApi.seen, flag: contributeApi.flag }
const nothing = () => () => undefined

/**
 * One look at Activity (activity.ts): a new one each time `look` changes, loaded at once. Null while
 * closed. `onSeen` runs once the newest rows have been marked seen.
 */
export function useActivity(look: number | null, limit: 20 | 50, onSeen: () => void): { list: ActivityList; state: ActivityState } | null {
  const list = useMemo(() => (look === null ? null : new ActivityList(calls, limit)), [look, limit])

  useEffect(() => {
    if (list === null) return
    void list.load()
    return () => list.close()
  }, [list])

  const state = useSyncExternalStore(list?.subscribe ?? nothing, () => list?.state ?? null)
  const markedSeen = state?.markedSeen === true
  useEffect(() => {
    if (markedSeen) onSeen()
  }, [markedSeen, onSeen])

  return list === null || state === null ? null : { list, state }
}

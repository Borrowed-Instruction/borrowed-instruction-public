import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { PictureAnswer } from '../../../shared/library'
import { contributeApi } from '../../api'
import { PictureContributions, type Contribution } from './contributing'

const nothing = () => () => undefined

/**
 * What the signed-in person does on an opened picture: the steps (contributing.ts) for this picture,
 * and their state, which loads what they've done on it. Null for someone signed out.
 */
export function useContributions(
  id: number,
  cached: PictureAnswer,
  me: string | null,
): { readonly steps: PictureContributions; readonly state: Contribution } | null {
  const steps = useMemo(() => (me === null ? null : new PictureContributions(id, cached, me, contributeApi)), [id, cached, me])

  useEffect(() => {
    if (steps === null) return
    void steps.load()
    return () => steps.close()
  }, [steps])

  const state = useSyncExternalStore(steps?.subscribe ?? nothing, () => steps?.state ?? null)
  return steps === null || state === null ? null : { steps, state }
}

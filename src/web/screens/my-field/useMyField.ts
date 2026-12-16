import { useEffect, useRef, useState } from 'react'
import { searchQuery } from '../../../shared/library'
import { ApiError, curatorApi } from '../../api'
import { toMyFieldResult, type FieldResult } from '../../library'
import type { Loaded } from '../../useApi'

type Shown = { readonly search: string; readonly version: number; readonly loaded: Loaded<FieldResult> }

/**
 * My field (GET /api/me/field, pull request 22): the signed-in person's saved pictures, with their own
 * search, and later pages joined on as they're asked for. A new `version` asks again from the first
 * page (after a picture closes, in case it was unsaved); meanwhile the last answer for the same search
 * stays on screen, so the field doesn't empty. Null while it's closed.
 */
export function useMyField(open: boolean, terms: string[], version: number): { result: Loaded<FieldResult> | null; loadMore: () => void } {
  const search = searchQuery(terms)
  const [shown, setShown] = useState<Shown | null>(null)
  const busy = useRef(false)
  // The latest terms, read when the search or version changes: the search names them all.
  const latest = useRef(terms)
  useEffect(() => {
    latest.current = terms
  })

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    curatorApi
      .myField(latest.current, null, { signal: controller.signal })
      .then(toMyFieldResult)
      .then(
        (data) => {
          if (!controller.signal.aborted) setShown({ search, version, loaded: { state: 'ready', data } })
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setShown({ search, version, loaded: { state: 'failed', status: error instanceof ApiError ? error.status : null } })
        },
      )
    return () => controller.abort()
  }, [open, search, version])

  const result: Loaded<FieldResult> | null = !open ? null : shown !== null && shown.search === search ? shown.loaded : { state: 'loading' }

  const loadMore = () => {
    if (!open || busy.current || shown === null || shown.search !== search || shown.version !== version) return
    const { loaded } = shown
    if (loaded.state !== 'ready' || loaded.data.kind !== 'images' || loaded.data.next === null) return
    busy.current = true
    curatorApi
      .myField(terms, loaded.data.next)
      .then(toMyFieldResult)
      .then((page) => {
        if (page.kind !== 'images') return
        setShown((had) => {
          // Joined on only if the field on screen is still the one this page follows.
          if (had === null || had.search !== search || had.version !== version) return had
          if (had.loaded.state !== 'ready' || had.loaded.data.kind !== 'images') return had
          const ids = new Set(had.loaded.data.images.map((image) => image.id))
          const images = [...had.loaded.data.images, ...page.images.filter((image) => !ids.has(image.id))]
          return { ...had, loaded: { state: 'ready', data: { ...had.loaded.data, images, next: page.next } } }
        })
      })
      .catch(() => {})
      .finally(() => {
        busy.current = false
      })
  }

  return { result, loadMore }
}

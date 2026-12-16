import { useMemo, useRef, useState } from 'react'
import { searchQuery } from '../../../shared/library'
import { api } from '../../api'
import { toFieldResult, type FieldResult, type LibraryImage } from '../../library'
import { useApi, type Loaded } from '../../useApi'

/**
 * A search's field (GET /api/field), with its later pages joined on as they're asked for. The terms
 * are sent in one order, so the same search, however it was typed, shares one cached answer.
 */
export function useField(terms: string[]): { result: Loaded<FieldResult> | null; loadMore: () => void } {
  const key = terms.length > 0 ? searchQuery(terms) : null
  const first = useApi(key === null ? null : 'field:' + key, (signal) => api.field(terms, null, { signal }).then(toFieldResult))
  const [more, setMore] = useState<{ key: string; images: LibraryImage[]; next: number | null } | null>(null)
  const busy = useRef(false)

  const result = useMemo((): Loaded<FieldResult> | null => {
    if (key === null) return null
    if (first.state !== 'ready' || first.data.kind !== 'images' || more === null || more.key !== key) return first
    return { state: 'ready', data: { ...first.data, images: [...first.data.images, ...more.images], next: more.next } }
  }, [key, first, more])

  const loadMore = () => {
    if (key === null || busy.current || result === null || result.state !== 'ready' || result.data.kind !== 'images') return
    const after = result.data.next
    if (after === null) return
    busy.current = true
    api
      .field(terms, after)
      .then(toFieldResult)
      .then((page) => {
        if (page.kind !== 'images') return
        setMore((had) => ({ key, images: [...(had !== null && had.key === key ? had.images : []), ...page.images], next: page.next }))
      })
      .catch(() => {})
      .finally(() => {
        busy.current = false
      })
  }

  return { result, loadMore }
}

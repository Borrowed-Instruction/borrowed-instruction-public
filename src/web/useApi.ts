import { useEffect, useRef, useState } from 'react'
import { ApiError } from './api'

/** One of the API's answers as a screen sees it: on its way, there, or not coming. */
export type Loaded<T> =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly data: T }
  /** status is the API's, or null when it couldn't be reached. */
  | { readonly state: 'failed'; readonly status: number | null }

/**
 * Loads an answer whenever `key` changes, and cancels the last request when it does. A null key
 * loads nothing. `load` is read when the key changes: the key must name everything it asks for.
 */
export function useApi<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [result, setResult] = useState<{ key: string; loaded: Loaded<T> } | null>(null)
  // The latest `load`, so a new one each render doesn't send the request again: only a new key does.
  const latest = useRef(load)
  useEffect(() => {
    latest.current = load
  })

  useEffect(() => {
    if (key === null) return
    const controller = new AbortController()
    latest.current(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ key, loaded: { state: 'ready', data } })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ key, loaded: { state: 'failed', status: error instanceof ApiError ? error.status : null } })
      },
    )
    return () => controller.abort()
  }, [key])

  return result !== null && result.key === key ? result.loaded : { state: 'loading' }
}

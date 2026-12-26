import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readingModeApi } from '../../api'
import { toDrawn, type LibraryImage } from '../../library'
import type { DrawnPair } from '../reading/drawn-pair'
import { randomPair, shownPair, type HomePairState } from './home-pair'

/**
 * The pair behind Home (home-pair.ts). For someone signed in it asks the server for one draw, the first time
 * Home shows, and Reading Mode goes on with it. A draw that fails says nothing: Reading Mode makes its own.
 */
export function useHomePair({ account, showing, images }: { account: HomePairState['account']; showing: boolean; images: LibraryImage[] }) {
  const [drawn, setDrawn] = useState<DrawnPair | null>(null)
  const [gaveUp, setGaveUp] = useState(false)
  const [picked, setPicked] = useState(() => ({ from: images, pair: randomPair(images, Math.random) }))
  if (picked.from !== images) setPicked({ from: images, pair: randomPair(images, Math.random) })
  /* One draw for each person signed in, however often Home shows again. */
  const asked = useRef(false)
  /** Counts each draw asked for or left, so a late answer is dropped. */
  const run = useRef(0)

  const wanted = account === 'signedIn' && showing
  useEffect(() => {
    if (!wanted || asked.current) return
    asked.current = true
    const mine = ++run.current
    const at = Date.now()
    readingModeApi
      .draw([], null)
      .then(toDrawn)
      .catch(() => [])
      .then((pictures) => {
        if (mine !== run.current) return
        if (pictures.length === 2) setDrawn({ pictures, at })
        else setGaveUp(true)
      })
  }, [wanted])

  const pickAgain = useCallback(() => setPicked((was) => ({ ...was, pair: randomPair(was.from, Math.random) })), [])
  /** Reading Mode showed this pair: it stays behind Home. */
  const seen = useCallback((pair: DrawnPair) => {
    run.current += 1
    asked.current = true
    setDrawn(pair)
  }, [])
  /** Reading Mode opens: a draw still on its way isn't waited for. */
  const settle = useCallback(() => {
    run.current += 1
    setGaveUp(true)
  }, [])
  /* Nothing drawn for one person stays for another, and nobody who has signed out is drawn for. */
  const startAgain = useCallback((mayDraw: boolean) => {
    run.current += 1
    asked.current = !mayDraw
    setDrawn(null)
    setGaveUp(false)
  }, [])
  const signedIn = useCallback(() => startAgain(true), [startAgain])
  const signedOut = useCallback(() => {
    startAgain(false)
    pickAgain()
  }, [startAgain, pickAgain])

  const shown = useMemo(() => shownPair({ account, drawn, gaveUp, picked: picked.pair }), [account, drawn, gaveUp, picked])
  return { shown, drawn, seen, settle, signedIn, signedOut, pickAgain }
}
